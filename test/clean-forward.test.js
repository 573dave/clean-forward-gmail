// Run with: node --test
// Loads src/Code.gs into a sandbox with small stand-ins for Google's services.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const CODE = fs.readFileSync(path.join(__dirname, '..', 'src', 'Code.gs'), 'utf8');
const MB = 1024 * 1024;

/** Records every CardService call, so tests can look for text and actions. */
function cardServiceStub(calls) {
  const builder = new Proxy({}, {
    get: (_, name) => (...args) => {
      calls.push([name, ...args]);
      return builder;
    }
  });
  return new Proxy({}, {
    get: (_, name) => (/^[A-Z]/.test(name)
      ? new Proxy({}, { get: (__, value) => value })
      : () => builder)
  });
}

function load({ messages = [], createDraft } = {}) {
  const calls = [];
  const drafts = [];
  const sandbox = {
    console: { error() {} },
    Session: { getScriptTimeZone: () => 'America/Chicago' },
    Utilities: {
      newBlob: (text) => ({ getDataAsString: () => text }),
      formatDate: (date, tz, format) => `${date.toISOString()}|${tz}|${format}`
    },
    CardService: cardServiceStub(calls),
    GmailApp: {
      getThreadById: () => ({ getMessages: () => messages }),
      getDraft: (id) => ({ id }),
      createDraft: createDraft || ((to, subject, body, options) => {
        drafts.push({ to, subject, body, options });
        return { getId: () => 'draft-1', getMessage: () => ({ getId: () => 'm-1' }) };
      })
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(CODE, sandbox);
  return { app: sandbox, calls, drafts };
}

function message({
  body = 'Hello', from = 'Amy Fox <amy@x.com>', subject = 'Budget', date = '2026-12-14T20:00:00Z',
  files = [], images = [], draft = false, trash = false
} = {}) {
  const blob = ([name, size]) => ({ getName: () => name, getSize: () => size });
  const fileBlobs = files.map(blob);
  const imageBlobs = images.map(blob);
  return {
    getFrom: () => from,
    getDate: () => new Date(date),
    getSubject: () => subject,
    getPlainBody: () => body,
    isDraft: () => draft,
    isInTrash: () => trash,
    getAttachments: ({ includeInlineImages = true, includeAttachments = true } = {}) => [
      ...(includeAttachments ? fileBlobs : []),
      ...(includeInlineImages ? imageBlobs : [])
    ]
  };
}

function forward(messages, options = {}) {
  const loaded = load({ messages, ...options });
  loaded.app.createCleanForwardFromContext({ gmail: { threadId: 't' } });
  return { ...loaded, draft: loaded.drafts[0], html: loaded.drafts[0]?.options.htmlBody };
}

const { app } = load();
const strip = (text, options) => app.stripQuotedText_(text, options);
const HEADERS = 'From: Bob Lee\nSent: Monday, December 14, 2026 2:00 PM\nTo: Amy Fox\nSubject: Budget';

// --- Which messages are included ---

test('leaves out unsent drafts and trashed messages', () => {
  const { html, draft } = forward([
    message({ body: 'Sent text' }),
    message({ body: 'PRIVATE DRAFT', draft: true, files: [['draft.pdf', 10]] }),
    message({ body: 'DELETED', trash: true })
  ]);
  assert.match(html, /Sent text/);
  assert.doesNotMatch(html, /PRIVATE DRAFT|DELETED|draft\.pdf/);
  assert.equal(draft.options.attachments, undefined);
});

test('explains when a thread holds only drafts or trash', () => {
  const { drafts, calls } = forward([message({ draft: true })]);
  assert.equal(drafts.length, 0);
  assert.match(JSON.stringify(calls), /no sent or received messages/i);
});

// --- Old quoted text is removed ---

test('removes an Outlook quote whose headers show only names', () => {
  assert.equal(strip(`Thanks!\n\n${HEADERS}\n\nOLD`), 'Thanks!');
});

test('removes an Outlook quote with addresses, bold labels or a separator', () => {
  assert.equal(strip('Thanks!\n\n*From:* Bob <bob@x.com>\n*Sent:* Monday\n*To:* Amy\n*Subject:* Hi\n\nOLD'), 'Thanks!');
  assert.equal(strip(`Thanks!\n\n${'_'.repeat(32)}\n${HEADERS}\n\nOLD`), 'Thanks!');
  assert.equal(strip(`Thanks!\n\n-----Original Message-----\n${HEADERS}\n\nOLD`), 'Thanks!');
});

test('removes Gmail and Apple Mail quotes, including wrapped headers', () => {
  assert.equal(strip('Yes\n\nOn Mon, Dec 14, 2026 at 2:00 PM Bob Lee <bob@x.com>\nwrote:\n\n> OLD\n> OLD'), 'Yes');
  assert.equal(strip('Yes\n\nOn Dec 14, 2026, at 2:00 PM, Bob Lee <bob@x.com> wrote:\n\nOLD unmarked'), 'Yes');
  assert.equal(strip('Yes\n\nBob Lee <bob@x.com> wrote:\n> OLD'), 'Yes');
});

test('works with Windows line endings', () => {
  assert.equal(strip('Yes\r\n\r\nOn Mon, Dec 14, 2026 at 2:00 PM Bob <bob@x.com> wrote:\r\n> OLD\r\n'), 'Yes');
});

// --- Real content is kept ---

test('keeps replies written below or between quotes', () => {
  const header = 'On Mon, Dec 14, 2026 at 2:00 PM Bob <bob@x.com> wrote:\n';
  assert.equal(strip(`${header}> Friday?\n\nYes, Friday works.`), 'Yes, Friday works.');
  assert.equal(strip(`${header}> Friday?\n\nYes.\n\n> Lunch?\n\nNo.`), 'Yes.\n\nNo.');
});

for (const [name, line] of [
  ['a sentence ending in "wrote:"', 'Here is what the client wrote:'],
  ['a dated sentence ending in "wrote:"', 'On 12/14 the client wrote:'],
  ['a sentence with an address and "wrote:"', 'On the 5th I emailed bob@x.com and he wrote:'],
  ['an ellipsis', '...'],
  ['a dashed divider', '----------'],
  ['an underscore divider', '_'.repeat(30)],
  ['a contact line', 'Please contact Jane Roe <jane@x.com>'],
  ['a shipping note', 'Sent via FedEx on Tuesday, tracking 123.'],
  ['a trip plan', 'From: Chicago\nTo: Boston\nDate: Friday']
]) {
  test(`keeps the text after ${name}`, () => {
    const result = strip(`One\n\nTwo\n\nThree\n\nFour\n\n${line}\n\nThe price is $500.`);
    assert.ok(result.includes(line), result);
    assert.match(result, /The price is \$500\.$/);
  });
}

test('keeps forwarded content from Gmail, Apple Mail and Outlook', () => {
  const headers = 'From: Bob <bob@x.com>\nDate: Mon, Dec 14, 2026 at 2:00 PM\nSubject: Budget\nTo: Amy <amy@x.com>';
  const gmail = strip(`FYI\n\n---------- Forwarded message ---------\n${headers}\n\nThe body\n\n> older`);
  for (const part of ['FYI', 'Forwarded message', 'From: Bob', 'The body', '> older']) assert.ok(gmail.includes(part), gmail);

  const apple = strip('FYI\n\nBegin forwarded message:\n\n> From: Bob <bob@x.com>\n> Subject: Budget\n> \n> The body');
  assert.match(apple, /^From: Bob/m);
  assert.match(apple, /^The body$/m);

  assert.match(strip(`FYI\n\n${HEADERS}\n\nThe body`, { isForward: true }), /The body$/);
});

test('treats a "Fwd:" subject as a forward but not "Re: Fwd:"', () => {
  const body = `Note\n\n${HEADERS}\n\nINNER`;
  assert.match(forward([message({ body, subject: 'FW: Budget' })]).html, /INNER/);
  assert.doesNotMatch(forward([message({ body, subject: 'RE: FW: Budget' })]).html, /INNER/);
});

test('keeps a forward that comes after a signature', () => {
  assert.match(strip('FYI\n\n-- \nAmy Fox\n\n---------- Forwarded message ---------\nThe body'), /The body/);
});

// --- Signatures and disclaimers ---

test('removes signatures from short emails', () => {
  assert.equal(strip('OK\n\nSent from my iPhone'), 'OK');
  assert.equal(strip('OK\n\nGet Outlook for iOS<https://aka.ms/o0ukef>'), 'OK');
  assert.equal(strip('OK\n-- \nBob Lee\n555-1212'), 'OK');
  assert.equal(strip('OK\n--\nBob Lee\n555-1212'), 'OK');
});

test('keeps a long section after a bare "--" divider', () => {
  const section = Array.from({ length: 12 }, (_, i) => `Point ${i}`).join('\n');
  assert.match(strip(`Intro\n--\n${section}`), /Point 11/);
});

test('removes a legal disclaimer but not what follows it', () => {
  const notice = 'CONFIDENTIALITY NOTICE: This email is intended only for the recipient\nand may be privileged.';
  assert.equal(strip(`Hello\n\n${notice}\n\nPS call me`), 'Hello\n\nPS call me');
  assert.match(strip('Hi\n\nThis message (including any attachments) is for the 3pm call.'), /3pm call/);
});

for (const text of [
  'This message and any attachments are confidential - the offer is $90k, start date May 1.',
  'Hi\nThis email (including any attachments) is my formal notice. The fee is $5000, intended for Q3.\nPay by Friday.',
  'Jane <jane@x.com> said:\nwe can do $400.\nThoughts?',
  'Hi,\nSee what Jane <jane@x.com> wrote:\n\n"We can do $400."\n\nThoughts?',
  'Photos:\nSent from my phone the damage pictures yesterday\nThanks',
  'Sent from mail on Tuesday to Bob\nThanks'
]) {
  test(`keeps ordinary text: ${text.slice(0, 40).replace(/\n/g, ' ')}`, () => {
    assert.equal(strip(text), text);
  });
}

test('removes common mobile signatures', () => {
  for (const signature of [
    'Sent from my iPhone 17 Pro Max', 'Sent from my iPad', 'Sent from my T-Mobile 5G Device',
    'Sent from my Verizon, Samsung Galaxy smartphone', 'Sent from my iPhone, please excuse typos.',
    'Sent from Mail for Windows 10', 'Sent from Yahoo Mail on Android', 'Sent from Outlook for iOS'
  ]) assert.equal(strip(`OK\n\n${signature}`), 'OK', signature);
});

test('names the pasted images it attached', () => {
  const { calls } = forward([message({ images: [['banner.png', 90000]] })]);
  assert.match(JSON.stringify(calls), /Pasted images attached: banner\.png/);
});

// --- Text and links ---

test('keeps emoji and rare characters, encoded so Gmail cannot garble them', () => {
  assert.equal(app.textToHtml_(strip('👍')), '&#x1F44D;');
  assert.equal(app.textToHtml_(strip('𠮷田')), '&#x20BB7;田');
});

test('keeps link text such as file names', () => {
  assert.equal(strip('Review contract.pdf <https://drive.example/x> now'), 'Review contract.pdf https://drive.example/x now');
  assert.equal(strip('See example.com <https://www.example.com/>'), 'See https://www.example.com/');
  assert.equal(strip('See https://a.com/x <https://a.com/x>'), 'See https://a.com/x');
});

test('links stop at quotes, brackets and punctuation', () => {
  const hrefs = (text) => [...app.textToHtml_(text).matchAll(/href="([^"]*)"/g)].map((match) => match[1]);
  assert.deepEqual(hrefs('"https://x.com/a" (https://x.com/b) <https://x.com/c> \'https://x.com/d\' https://x.com/e.'),
    ['https://x.com/a', 'https://x.com/b', 'https://x.com/c', 'https://x.com/d', 'https://x.com/e']);
  assert.deepEqual(hrefs('https://x.com/A_(b) https://x.com/?a=1&b=2'),
    ['https://x.com/A_(b)', 'https://x.com/?a=1&amp;b=2']);
});

test('escapes HTML in every field', () => {
  const bad = '<img src=x onerror=1>';
  const { html } = forward([
    message({ body: `${bad} https://x.com/"onclick="1`, from: `"${bad}" <a@x.com>`, files: [[bad, 10]] }),
    message({ from: 'Bob <b@x.com>' })
  ]);
  assert.doesNotMatch(html, /<img|"onclick/);
});

test('joins wrapped lines but keeps greetings, sign-offs and short lines', () => {
  const first = 'This is a paragraph that was wrapped by the mail program at about here and';
  assert.equal(strip(`Hi Bob,\n${first}\ncontinues on the next line.\nThanks,\nAmy`),
    `Hi Bob,\n${first} continues on the next line.\nThanks,\nAmy`);
  assert.equal(strip('Total: $500\nDue: Friday'), 'Total: $500\nDue: Friday');
  assert.equal(strip('- one\n- two'), '- one\n- two');
});

test('shows full dates with year and time zone', () => {
  const formatted = app.formatDate_(new Date('2026-12-14T20:00:00Z'));
  assert.match(formatted, /\|America\/Chicago\|/);
  assert.match(formatted, /yyyy.*h:mm a z/);
});

test('handles very long unbroken text quickly', () => {
  const started = Date.now();
  app.textToHtml_(strip(`${'a'.repeat(200000)}\n${'https://x.com/' + '.'.repeat(20000)}\nhttps://x.com/${')'.repeat(20000)}`));
  strip('x<http://'.repeat(2000));
  assert.ok(Date.now() - started < 5000);
});

// --- Attachments ---

test('attaches files once and includes pasted images', () => {
  const { draft, html } = forward([
    message({ files: [['a.pdf', 5000]], images: [['shot.png', 90000]] }),
    message({ body: '', files: [['a.pdf', 5000]] })
  ]);
  assert.deepEqual([...draft.options.attachments].map((file) => file.getName()), ['a.pdf', 'shot.png']);
  assert.match(html, /shot\.png/);
  assert.match(html, /no new text; see attachments/);
});

test('leaves out tiny logo images and says so', () => {
  const { draft, calls } = forward([message({ images: [['logo.png', 900]] })]);
  assert.equal(draft.options.attachments, undefined);
  assert.match(JSON.stringify(calls), /1 small image/);
});

test('still creates the draft when files are over the size limit, and names them', () => {
  const { draft, html, calls } = forward([message({ files: [['big.zip', 20 * MB], ['huge.zip', 10 * MB], ['ok.txt', 10]] })]);
  assert.deepEqual([...draft.options.attachments].map((file) => file.getName()), ['big.zip', 'ok.txt']);
  assert.match(html, /huge\.zip[\s\S]*not attached/);
  assert.match(JSON.stringify(calls), /huge\.zip/);
});

// --- Draft and sidebar ---

test('keeps a 60-message thread under the Gmail clipping limit', () => {
  const { html } = forward(Array.from({ length: 60 }, () => message({ body: 'OK' })));
  assert.ok(Buffer.byteLength(html) < 100000, `${Buffer.byteLength(html)} bytes`);
});

test('warns when a draft is long enough for Gmail to clip', () => {
  const { calls } = forward([message({ body: 'word '.repeat(30000) })]);
  assert.match(JSON.stringify(calls), /View entire message/);
});

test('opens the draft without a hard-coded account', () => {
  const { app: loaded, calls } = forward([message()]);
  assert.ok(calls.some(([name]) => name === 'setComposeAction'));
  assert.ok(calls.some(([name, value]) => name === 'setParameters' && value.draftId === 'draft-1'));
  assert.doesNotMatch(CODE, /\/u\/0/);
  loaded.openCreatedDraft({ parameters: { draftId: 'draft-1' } });
  assert.ok(calls.some(([name, value]) => name === 'setGmailDraft' && value.id === 'draft-1'));
});

test('shows an error when the draft cannot be created', () => {
  const { calls } = forward([message()], { createDraft: () => { throw new Error('quota'); } });
  assert.match(JSON.stringify(calls), /Couldn't create the draft/);
});

test('lists each participant once, by address', () => {
  const people = app.extractParticipants_([
    message({ from: 'Amy <amy@x.com>' }), message({ from: 'Amy Fox <AMY@x.com>' }), message({ from: 'Amy <amy@other.com>' })
  ]);
  assert.equal(JSON.stringify(people), JSON.stringify(['Amy', 'Amy']));
});
