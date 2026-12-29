/**
 * Clean Forward - Gmail Add-on
 *
 * A Gmail add-on that creates clean, readable forwarded email threads by:
 * - Removing quoted text, reply headers, and signatures
 * - Displaying messages in chronological order
 * - Presenting conversations in a beautiful timeline format
 * - Collecting attachments and pasted images without duplicates
 * - Converting URLs to clickable links
 *
 * Install (no command line needed):
 * 1. Create a new project at https://script.new
 * 2. Replace everything in Code.gs with this file
 * 3. appsscript.json is hidden by default. In Project Settings (gear icon),
 *    check 'Show "appsscript.json" manifest file in editor'
 * 4. Back in the editor, replace everything in appsscript.json with
 *    src/appsscript.json from the repo
 * 5. Deploy > Test deployments > Install, then open an email in Gmail
 *
 * Full instructions: https://github.com/573dave/clean-forward-gmail#-installation
 *
 * @author 573dave
 * @license MIT
 * @version 2.1.0
 */

/** Gmail's 25 MB limit, less some room for the message itself. */
const MAX_ATTACHMENT_BYTES_ = 24 * 1024 * 1024;

/** Inline images smaller than this are usually signature logos or icons. */
const MIN_INLINE_IMAGE_BYTES_ = 5 * 1024;

/** Gmail hides the end of messages larger than about 102 KB. */
const GMAIL_CLIP_BYTES_ = 100 * 1000;

/** A line at least this long, and no longer than the maximum, was probably wrapped. */
const WRAPPED_LINE_MIN_ = 65;
const WRAPPED_LINE_MAX_ = 80;

/** A bare "--" starts a signature only if this many lines or fewer follow it. */
const MAX_BARE_SIGNATURE_LINES_ = 8;

/** Longest "On <date>, <name> wrote:" header, in lines, once wrapped. */
const MAX_QUOTE_HEADER_LINES_ = 4;

/**
 * Patterns for finding quoted text, forwards, signatures and disclaimers.
 *
 * @constant
 * @type {Object.<string, RegExp>}
 */
const REGEX_PATTERNS_ = {
  forwardSubject: /^\s*(fwd?)\s*:/i,
  // Gmail writes 10 dashes before and 9 after, so don't expect an exact count
  forwardMarker: /^([-_]{5,}\s*forwarded message\s*[-_]{5,}|begin forwarded message:)$/i,
  originalMarker: /^-{3,}\s*original (message|appointment)\s*-{3,}$/i,
  underscoreSeparator: /^_{20,}$/,
  // "From: ..." and similar; Outlook's bold labels arrive as "*From:* ..."
  headerLine: /^\*?(from|sent|date|to|cc|bcc|reply-to|subject|importance|attachments)\s*:\*?/i,
  // "John Doe <john@example.com> wrote:"
  personWrote: /^[^<]{0,80}<[^<>\s]+@[^<>\s]+>\s*(wrote|said|replied)\s*:$/i,
  onDateStart: /^on\s.*\d/i,
  wroteEnd: /wrote:$/i,
  // A date with a year, then a time or an email address
  fullQuoteHeader: /(\b\d{4}\b|\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2}).*(\d{1,2}[:.]\d{2}|\S@\S+\.\S)/,
  bareSignature: /^--\s*$/,
  // "Sent from my iPhone 17 Pro, please excuse typos", but not "Sent from my phone the pictures"
  mobileSignature: /^sent from my (iphone|ipad|android|phone|mobile|samsung|galaxy|pixel|blackberry|windows|verizon|t-mobile)([ ,\/-]+(iphone|samsung|galaxy|pixel|wireless|smartphone|phone|tablet|device|lte|pro|max|plus|mini|ultra|air|[a-z]?\d+[a-z]*))*([ .,-]+(please )?(excuse|pardon|forgive)\b.*)?\.?$/i,
  mailAppSignature: /^(sent from (outlook|yahoo mail|mail|proton mail|gmail mobile)( (for|on) (ios|android|iphone|ipad|mac|macos|windows|mobile|desktop)( \d+)?)?|(get|download) outlook for \w+)\.?(\s+https?:\/\/\S+)?$/i,
  disclaimerStart: /^\*?(for intended recipients only|confidentiality notice|this (message|e-?mail)( and any attachments| \(including any attachments\)))/i,
  legalTerms: /intended (only|solely|exclusively) for|intended recipient|(sole|exclusive) use of|received this [\w-]+( \w+)? in error|may (contain|be) .{0,60}(privileged|confidential)|legally privileged/i,
  listMarker: /^([-*+•]\s+|\d+[.)]\s+)/
};

/**
 * Main entry point for the Gmail add-on.
 * Builds the sidebar card with the "Create clean forward draft" button.
 *
 * @param {Object} e - The event object from Gmail containing context information
 * @returns {Card[]} Array of Card objects to display in the Gmail sidebar
 */
function buildAddOn(e) {
  const card = CardService.newCardBuilder()
    .setHeader(
      CardService.newCardHeader()
        .setTitle('Clean Forward')
        .setSubtitle('Generate a readable conversation summary')
    )
    .addSection(
      CardService.newCardSection()
        .addWidget(
          CardService.newTextParagraph()
            .setText(
              'Click the button below to create a new draft with this thread ' +
              'cleaned up into a chronological, readable conversation.'
            )
        )
        .addWidget(
          CardService.newTextButton()
            .setText('Create clean forward draft')
            .setTextButtonStyle(CardService.TextButtonStyle.FILLED)
            .setOnClickAction(
              CardService.newAction()
                .setFunctionName('createCleanForwardFromContext')
            )
        )
    )
    .build();

  return [card];
}

/**
 * Action handler for the "Create clean forward draft" button.
 *
 * @param {Object} e - The event object from Gmail containing threadId
 * @returns {ActionResponse} Response that shows the result or an error
 */
function createCleanForwardFromContext(e) {
  try {
    const thread = getCurrentThreadFromEvent_(e);
    if (!thread) {
      return buildNotification_('No thread found. Open an email and try again.');
    }

    const result = createCleanForwardDraftFromThread_(thread);
    if (!result) {
      return buildNotification_('This thread has no sent or received messages to forward.');
    }

    return CardService.newActionResponseBuilder()
      .setNavigation(CardService.newNavigation().pushCard(buildResultCard_(result)))
      .setNotification(
        CardService.newNotification().setText(`Draft created: ${result.subject}`)
      )
      .build();
  } catch (err) {
    console.error(err);
    return buildNotification_(
      "Couldn't create the draft. See Executions in the Apps Script editor for details."
    );
  }
}

/**
 * Opens the draft when the user clicks "View Draft". Gmail opens it in the
 * account the add-on is running in, so no account-specific link is needed.
 *
 * @param {Object} e - Event object with the draftId parameter
 * @returns {ComposeActionResponse} Response that opens the draft
 */
function openCreatedDraft(e) {
  return CardService.newComposeActionResponseBuilder()
    .setGmailDraft(GmailApp.getDraft(e.parameters.draftId))
    .build();
}

/**
 * Goes back to the main card when the user clicks "Create Another".
 *
 * @param {Object} e - The event object (not used)
 * @returns {ActionResponse} Response to navigate back to the previous card
 */
function resetToMainCard(e) {
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().popCard())
    .build();
}

/**
 * Builds a response that only shows a short message.
 *
 * @private
 * @param {string} text - Message to show
 * @returns {ActionResponse} Response with a notification
 */
function buildNotification_(text) {
  return CardService.newActionResponseBuilder()
    .setNotification(CardService.newNotification().setText(text))
    .build();
}

/**
 * Builds the card shown after a draft is created, including any warnings.
 *
 * @private
 * @param {{subject: string, draftId: string, warnings: string[]}} result
 * @returns {Card} The result card
 */
function buildResultCard_(result) {
  const section = CardService.newCardSection()
    .addWidget(
      CardService.newTextParagraph()
        .setText('Your clean forward draft has been created. Check it before you send it.')
    );

  for (const warning of result.warnings) {
    section.addWidget(
      CardService.newTextParagraph().setText(`<b>Note:</b> ${sanitizeHtml_(warning)}`)
    );
  }

  section
    .addWidget(
      CardService.newTextButton()
        .setText('View Draft')
        .setTextButtonStyle(CardService.TextButtonStyle.FILLED)
        .setComposeAction(
          CardService.newAction()
            .setFunctionName('openCreatedDraft')
            .setParameters({ draftId: result.draftId }),
          CardService.ComposedEmailType.STANDALONE_DRAFT
        )
    )
    .addWidget(
      CardService.newTextButton()
        .setText('Create Another')
        .setTextButtonStyle(CardService.TextButtonStyle.TEXT)
        .setOnClickAction(
          CardService.newAction().setFunctionName('resetToMainCard')
        )
    );

  return CardService.newCardBuilder()
    .setHeader(
      CardService.newCardHeader()
        .setTitle('Draft Created!')
        .setSubtitle(result.subject)
    )
    .addSection(section)
    .build();
}

/**
 * Extracts the Gmail thread from the add-on event object.
 *
 * @private
 * @param {Object} e - Event object containing gmail.threadId
 * @returns {GmailThread|null} The Gmail thread object or null if not found
 */
function getCurrentThreadFromEvent_(e) {
  if (!e || !e.gmail || !e.gmail.threadId) return null;
  return GmailApp.getThreadById(e.gmail.threadId);
}

/**
 * Processes a Gmail thread and creates a clean forward draft.
 * Unsent drafts and trashed messages are left out, so that private or deleted
 * text never ends up in the forward.
 *
 * @private
 * @param {GmailThread} thread - The Gmail thread to process
 * @returns {{subject: string, draftId: string, warnings: string[]}|null}
 *   The created draft, or null if there is nothing to forward
 */
function createCleanForwardDraftFromThread_(thread) {
  const messages = thread.getMessages()
    .filter((msg) => !msg.isDraft() && !msg.isInTrash())
    .sort((a, b) => a.getDate() - b.getDate());
  if (messages.length === 0) return null;

  const attachments = collectAttachments_(messages);
  const cards = messages.map((msg, i) =>
    buildMessageHtml_(msg, attachments.perMessage[i], i === messages.length - 1)
  );
  const htmlBody = buildConversationHtml_(extractParticipants_(messages), cards);

  const subject = `FWD: ${messages[0].getSubject() || 'Forwarded Conversation'}`;
  const options = attachments.blobs.length > 0
    ? { htmlBody, attachments: attachments.blobs }
    : { htmlBody };
  const draft = GmailApp.createDraft('', subject, 'This email requires HTML view.', options);

  return {
    subject,
    draftId: draft.getId(),
    warnings: buildWarnings_(attachments, htmlBody)
  };
}

/**
 * Lists anything the user should know before sending the draft.
 *
 * @private
 * @param {{tooLarge: string[], pastedImages: string[], smallImageCount: number}} attachments
 * @param {string} htmlBody - The finished HTML
 * @returns {string[]} Warnings in plain language
 */
function buildWarnings_(attachments, htmlBody) {
  const warnings = [];
  if (attachments.tooLarge.length > 0) {
    warnings.push(
      `Not attached, because of Gmail's 25 MB limit: ${attachments.tooLarge.join(', ')}.`
    );
  }
  if (attachments.pastedImages.length > 0) {
    warnings.push(
      `Pasted images attached: ${attachments.pastedImages.join(', ')}. Remove any logos you don't need.`
    );
  }
  if (attachments.smallImageCount > 0) {
    const count = attachments.smallImageCount;
    warnings.push(
      `Left out ${count} small ${count === 1 ? 'image' : 'images'}, such as signature logos.`
    );
  }
  if (utf8Length_(htmlBody) > GMAIL_CLIP_BYTES_) {
    warnings.push(
      'This draft is long. Gmail recipients may need to click "View entire message" to see it all.'
    );
  }
  return warnings;
}

/**
 * Counts the bytes a string takes up as UTF-8.
 *
 * @private
 * @param {string} text - Text to measure
 * @returns {number} Size in bytes
 */
function utf8Length_(text) {
  return encodeURIComponent(text.replace(/[\uD800-\uDFFF]/g, '??'))
    .replace(/%[0-9A-F]{2}/g, '.').length;
}

/**
 * Decides which files go on the draft. Files are de-duplicated by name and
 * size, and files that would take the draft over Gmail's limit are left off.
 *
 * @private
 * @param {GmailMessage[]} messages - Messages in display order
 * @returns {{perMessage: Array<Array<{name: string, size: number, attached: boolean}>>,
 *   blobs: BlobSource[], tooLarge: string[], pastedImages: string[], smallImageCount: number}}
 */
function collectAttachments_(messages) {
  const attachedByKey = new Map();
  const smallImageKeys = new Set();
  const blobs = [];
  const tooLarge = [];
  const pastedImages = [];
  let totalBytes = 0;

  const perMessage = messages.map((msg) => {
    const files = msg.getAttachments({ includeInlineImages: false, includeAttachments: true });
    const inlineImages = msg.getAttachments({ includeInlineImages: true, includeAttachments: false });
    const largeImages = inlineImages.filter((image) => image.getSize() >= MIN_INLINE_IMAGE_BYTES_);
    inlineImages
      .filter((image) => image.getSize() < MIN_INLINE_IMAGE_BYTES_)
      .forEach((image) => smallImageKeys.add(`${image.getName()}|${image.getSize()}`));

    return [...files, ...largeImages].map((file) => {
      const name = file.getName();
      const size = file.getSize();
      const key = `${name}|${size}`;
      if (!attachedByKey.has(key)) {
        const fits = totalBytes + size <= MAX_ATTACHMENT_BYTES_;
        attachedByKey.set(key, fits);
        if (fits) {
          totalBytes += size;
          blobs.push(file);
          if (largeImages.includes(file)) pastedImages.push(name);
        } else {
          tooLarge.push(name);
        }
      }
      return { name, size, attached: attachedByKey.get(key) };
    });
  });

  return { perMessage, blobs, tooLarge, pastedImages, smallImageCount: smallImageKeys.size };
}

/**
 * Wraps the message cards in the page header and container.
 * The HTML here and below is kept short because Gmail clips large messages.
 *
 * @private
 * @param {string[]} participants - Participant names
 * @param {string[]} cards - HTML for each message
 * @returns {string} Complete HTML body
 */
function buildConversationHtml_(participants, cards) {
  const summary = participants.length > 1
    ? '<p style="margin:4px 0 0;font-size:12px;color:#6b7280">' +
      `Participants: ${sanitizeHtml_(participants.join(', '))} (${participants.length} people)</p>`
    : '';

  return '<div style="font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;' +
    'background:#f8fafc;padding:24px 16px;line-height:1.5">' +
    '<div style="max-width:760px;margin:0 auto">' +
    '<div style="background:#fff;border-radius:12px;padding:20px 24px;margin-bottom:20px;box-shadow:0 1px 3px rgba(0,0,0,.1)">' +
    '<h2 style="margin:0 0 4px;font-size:22px;font-weight:600;color:#111827">Conversation Summary</h2>' +
    '<p style="margin:0;font-size:14px;color:#6b7280">Chronological view of this email thread (oldest to newest).</p>' +
    `${summary}</div>${cards.join('')}</div></div>`;
}

/**
 * Builds the timeline card for one message.
 *
 * @private
 * @param {GmailMessage} msg - The message
 * @param {Array<{name: string, size: number, attached: boolean}>} files - Its files
 * @param {boolean} isLatest - Whether this is the newest message
 * @returns {string} HTML for the card
 */
function buildMessageHtml_(msg, files, isLatest) {
  const from = parseEmailFrom_(msg.getFrom());
  const isForward = REGEX_PATTERNS_.forwardSubject.test(msg.getSubject() || '');
  const emptyText = files.length > 0 ? '(no new text; see attachments)' : '(no new text)';
  const body = textToHtml_(stripQuotedText_(msg.getPlainBody(), { isForward })) ||
    `<i style="color:#9ca3af">${emptyText}</i>`;

  const dot = isLatest ? '#2563eb' : '#9ca3af';
  const border = isLatest ? '#dbeafe' : '#f3f4f6';
  const background = isLatest
    ? 'background-color:#fff;background-image:linear-gradient(135deg,#fff,#f0f9ff)'
    : 'background-color:#fff';

  return '<div style="display:flex;margin-bottom:16px">' +
    '<div style="width:4px;margin:0 26px 0 14px;background:#e5e7eb;border-radius:4px;flex-shrink:0">' +
    `<div style="width:12px;height:12px;margin:10px 0 0 -6px;border-radius:50%;border:2px solid #fff;background:${dot}"></div></div>` +
    `<div style="flex:1;min-width:0;${background};border:1px solid ${border};border-radius:10px;padding:14px 16px;box-shadow:0 1px 3px rgba(0,0,0,.08)">` +
    '<div style="display:flex;justify-content:space-between;margin-bottom:8px">' +
    `<b style="font-size:14px;color:#111827">${sanitizeHtml_(from.name || from.email)}</b>` +
    `<span style="font-size:11px;color:#6b7280;margin-left:12px">${sanitizeHtml_(formatDate_(msg.getDate()))}</span></div>` +
    `<div style="font-size:14px;color:#374151;white-space:pre-wrap;overflow-wrap:anywhere">${body}</div>` +
    `${buildAttachmentsHtml_(files)}</div></div>`;
}

/**
 * Builds the list of files shown under a message.
 *
 * @private
 * @param {Array<{name: string, size: number, attached: boolean}>} files
 * @returns {string} HTML for the list, or an empty string if there are no files
 */
function buildAttachmentsHtml_(files) {
  if (files.length === 0) return '';

  const items = files.map((file) => {
    const sizeKb = Math.max(1, Math.round(file.size / 1024));
    const note = file.attached ? '' : ', not attached: too large';
    return `<li><b>${sanitizeHtml_(file.name)}</b> (${sizeKb} KB${note})</li>`;
  });

  return '<div style="margin-top:12px;padding:10px 12px;border-radius:8px;border:1px solid #dbeafe;background:#eff6ff;font-size:13px;color:#111827">' +
    '<b style="font-size:12px;color:#1e40af">[ATTACHMENTS]</b> ' +
    `(${files.length} ${files.length === 1 ? 'file' : 'files'})` +
    `<ul style="margin:6px 0 0 20px;padding:0">${items.join('')}</ul></div>`;
}

/**
 * Formats a date in full, with year and time zone. Recipients may read the
 * forward days later or elsewhere, so "Today" or "Wed" would mislead them.
 *
 * @private
 * @param {Date} date - The date to format
 * @returns {string} For example "Mon, Dec 14, 2026, 2:00 PM CST"
 */
function formatDate_(date) {
  return Utilities.formatDate(date, Session.getScriptTimeZone(), 'EEE, MMM d, yyyy, h:mm a z');
}

/**
 * Lists the people who wrote in the thread, once per email address.
 *
 * @private
 * @param {GmailMessage[]} messages - Array of Gmail messages
 * @returns {string[]} Names, or addresses where there is no name
 */
function extractParticipants_(messages) {
  const byEmail = new Map();
  for (const msg of messages) {
    const { name, email } = parseEmailFrom_(msg.getFrom());
    const key = email.toLowerCase();
    if (!byEmail.has(key)) byEmail.set(key, name || email);
  }
  return [...byEmail.values()];
}

/**
 * Parses an email "From" field into name and email components.
 * Handles formats like "John Doe <john@example.com>" and plain emails.
 *
 * @private
 * @param {string} fromString - The raw "From" field from a Gmail message
 * @returns {{name: string, email: string}} The name and address
 */
function parseEmailFrom_(fromString) {
  if (!fromString) return { name: '', email: '' };

  const match = fromString.match(/^(.+?)\s*<([^<>]+)>$/);
  if (match) {
    return {
      name: match[1].trim().replace(/^["']|["']$/g, ''),
      email: match[2].trim()
    };
  }

  // If no angle brackets, it's just an email
  return { name: fromString.trim(), email: fromString.trim() };
}

/**
 * Removes quoted replies, signatures and legal disclaimers from a message.
 *
 * Only text that clearly matches a known format is removed. When in doubt the
 * text stays: extra text is easy to delete from the draft, but missing text is
 * easy to overlook. Forwarded content is kept as it is, because it may not
 * appear anywhere else in the thread.
 *
 * @private
 * @param {string} plainBody - Raw plain text body from Gmail message
 * @param {{isForward: boolean}} [options] - Whether the subject marks a forward
 * @returns {string} Cleaned message body
 */
function stripQuotedText_(plainBody, { isForward = false } = {}) {
  if (!plainBody) return '';

  const lines = cleanPlainTextArtifacts_(cleanUnicodeArtifacts_(plainBody)).split('\n');
  const kept = [];
  let i = 0;

  while (i < lines.length) {
    const trimmed = lines[i].trim();

    if (startsForward_(lines, i, isForward)) {
      kept.push('', ...unquoteForward_(lines.slice(i)));
      break;
    }
    if (startsOldMessage_(lines, i)) break;

    const quoteHeader = matchQuoteHeader_(lines, i);
    if (quoteHeader) {
      const next = nextTextLine_(lines, i + quoteHeader.length);
      // Quotes marked with ">" are skipped line by line, which keeps any reply
      // written below them. Without ">", the rest is the old message.
      if (next.startsWith('>')) {
        i += quoteHeader.length;
        continue;
      }
      if (quoteHeader.isCertain && !isForward) break;
    }

    if (trimmed.startsWith('>') ||
        REGEX_PATTERNS_.mobileSignature.test(trimmed) ||
        REGEX_PATTERNS_.mailAppSignature.test(trimmed)) {
      i++;
      continue;
    }

    // A disclaimer comes after the message, so never treat the first text as one
    const hasText = kept.some((line) => line.trim() !== '');
    const skipTo = findSignatureEnd_(lines, i, isForward) ||
      (hasText ? findDisclaimerEnd_(lines, i) : null);
    if (skipTo) {
      i = skipTo;
      continue;
    }

    kept.push(lines[i]);
    i++;
  }

  return collapseSoftLineBreaks_(kept.join('\n'));
}

/**
 * Checks whether forwarded content starts at a line.
 *
 * @private
 * @param {string[]} lines - All lines
 * @param {number} i - Line to check
 * @param {boolean} isForward - Whether the subject marks this as a forward
 * @returns {boolean} True if a forward starts here
 */
function startsForward_(lines, i, isForward) {
  return REGEX_PATTERNS_.forwardMarker.test(lines[i].trim()) ||
    (isForward && startsOldMessage_(lines, i));
}

/**
 * Checks whether an Outlook-style copy of an older message starts at a line:
 * a block of headers, with or without a separator above it.
 *
 * @private
 * @param {string[]} lines - All lines
 * @param {number} i - Line to check
 * @returns {boolean} True if an old message starts here
 */
function startsOldMessage_(lines, i) {
  const trimmed = lines[i].trim();
  const isSeparator = REGEX_PATTERNS_.originalMarker.test(trimmed) ||
    REGEX_PATTERNS_.underscoreSeparator.test(trimmed);
  if (!isSeparator) return isHeaderBlock_(lines, i);

  const next = lines.findIndex((line, index) => index > i && line.trim() !== '');
  return next !== -1 && isHeaderBlock_(lines, next);
}

/**
 * Checks for a block of email headers. It must start with From and include
 * Subject and a date, so ordinary text such as "From: Chicago" is left alone.
 *
 * @private
 * @param {string[]} lines - All lines
 * @param {number} start - Line to check
 * @returns {boolean} True if a header block starts here
 */
function isHeaderBlock_(lines, start) {
  const labelOf = (line) => {
    const match = line.trim().match(REGEX_PATTERNS_.headerLine);
    return match ? match[1].toLowerCase() : null;
  };
  if (labelOf(lines[start]) !== 'from') return false;

  const labels = new Set();
  for (let i = start; i < lines.length && lines[i].trim() !== ''; i++) {
    labels.add(labelOf(lines[i]));
    if (labels.has('subject') && (labels.has('sent') || labels.has('date'))) return true;
  }
  return false;
}

/**
 * Matches the line that introduces a quoted reply, such as
 * "On Mon, Dec 14, 2026 at 2:00 PM John Doe <john@example.com> wrote:".
 * Mail programs often wrap it over several lines.
 *
 * @private
 * @param {string[]} lines - All lines
 * @param {number} start - Line to check
 * @returns {{length: number, isCertain: boolean}|null} Number of lines, and
 *   whether it could only be a quote header; null if there is no match
 */
function matchQuoteHeader_(lines, start) {
  const first = lines[start].trim();
  if (!REGEX_PATTERNS_.onDateStart.test(first)) {
    return REGEX_PATTERNS_.personWrote.test(first) ? { length: 1, isCertain: false } : null;
  }

  let joined = '';
  for (let length = 1; length <= MAX_QUOTE_HEADER_LINES_; length++) {
    const line = (lines[start + length - 1] || '').trim();
    if (line === '') return null;
    joined = `${joined} ${line}`.trim();
    if (REGEX_PATTERNS_.wroteEnd.test(joined)) {
      return { length, isCertain: REGEX_PATTERNS_.fullQuoteHeader.test(joined) };
    }
  }
  return null;
}

/**
 * Returns the next line that isn't blank.
 *
 * @private
 * @param {string[]} lines - All lines
 * @param {number} start - Where to start looking
 * @returns {string} The trimmed line, or an empty string if there is none
 */
function nextTextLine_(lines, start) {
  return (lines.slice(start).find((line) => line.trim() !== '') || '').trim();
}

/**
 * Removes one level of ">" from forwarded content if the whole forward is
 * marked that way, as Apple Mail does.
 *
 * @private
 * @param {string[]} lines - Lines starting with the forward marker
 * @returns {string[]} The marker and the forwarded lines
 */
function unquoteForward_(lines) {
  const [marker, ...rest] = lines;
  if (!nextTextLine_(rest, 0).startsWith('>')) return lines;
  return [marker, ...rest.map((line) => line.replace(/^\s*> ?/, ''))];
}

/**
 * If a signature starts at a line, finds where it ends: at quoted or forwarded
 * content, or at the end of the message.
 *
 * @private
 * @param {string[]} lines - All lines
 * @param {number} start - Line to check
 * @param {boolean} isForward - Whether the subject marks this as a forward
 * @returns {number|null} Index of the first line after it, or null
 */
function findSignatureEnd_(lines, start, isForward) {
  if (!REGEX_PATTERNS_.bareSignature.test(lines[start])) return null;

  let end = start + 1;
  while (end < lines.length &&
      !lines[end].trim().startsWith('>') &&
      !startsForward_(lines, end, isForward) &&
      !startsOldMessage_(lines, end) &&
      !matchQuoteHeader_(lines, end)) {
    end++;
  }

  // "-- " with a trailing space is the standard signature marker. People also
  // type "--" as a divider, so only trust that when little text follows.
  const isStandard = lines[start].startsWith('-- ');
  const textLines = lines.slice(start + 1, end).filter((line) => line.trim() !== '').length;
  return isStandard || textLines <= MAX_BARE_SIGNATURE_LINES_ ? end : null;
}

/**
 * If a legal disclaimer starts at a line, finds the end of its paragraph.
 *
 * @private
 * @param {string[]} lines - All lines
 * @param {number} start - Line to check
 * @returns {number|null} Index of the first line after it, or null
 */
function findDisclaimerEnd_(lines, start) {
  if (!REGEX_PATTERNS_.disclaimerStart.test(lines[start].trim())) return null;

  let end = start;
  while (end < lines.length && lines[end].trim() !== '') end++;
  const paragraph = lines.slice(start, end).join(' ');
  return REGEX_PATTERNS_.legalTerms.test(paragraph) ? end : null;
}

/**
 * Converts plain text to HTML with proper escaping and linkification.
 *
 * @private
 * @param {string} text - Plain text to convert
 * @returns {string} HTML-safe text with clickable links
 */
function textToHtml_(text) {
  if (!text) return '';
  return linkifyUrls_(sanitizeHtml_(text)).replace(/\n/g, '<br>');
}

/**
 * Converts HTTP(S) URLs in already-escaped text to clickable links.
 *
 * @private
 * @param {string} text - Escaped text that may contain URLs
 * @returns {string} Text with URLs converted to <a> tags
 */
function linkifyUrls_(text) {
  // Stop at whitespace and at escaped double quotes and angle brackets
  return text.replace(/https?:\/\/(?:(?!&quot;|&lt;|&gt;)[^\s<])+/g, (match) => {
    const url = trimUrlEnd_(match);
    return `<a href="${url}" style="color:#2563eb">${url}</a>${match.slice(url.length)}`;
  });
}

/**
 * Removes punctuation that belongs to the sentence rather than the URL.
 *
 * @private
 * @param {string} url - Escaped URL
 * @returns {string} The URL without trailing punctuation
 */
function trimUrlEnd_(url) {
  const count = (char) => url.split(char).length - 1;
  const extra = { ')': count(')') - count('('), ']': count(']') - count('[') };
  let end = url.length;

  while (end > 0) {
    const tail = url.slice(Math.max(0, end - 12), end);
    const last = tail.slice(-1);
    if (tail.endsWith('&#39;')) {
      end -= 5;
    } else if (extra[last] > 0) {
      extra[last]--;
      end--;
    } else if (/[.,;:!?]/.test(last) && !/&#?\w+;$/.test(tail)) {
      end--;
    } else {
      break;
    }
  }
  return url.slice(0, end);
}

/**
 * Escapes HTML special characters to prevent XSS attacks. Emoji and other
 * characters that Gmail drafts can garble are written as numeric entities.
 *
 * @private
 * @param {string} str - String to escape
 * @returns {string} HTML-safe string
 */
function sanitizeHtml_(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\u2600-\u27BF\uFE0F]/g,
      (char) => `&#x${char.codePointAt(0).toString(16).toUpperCase()};`);
}

/**
 * Normalizes line endings, quotes, dashes and invisible characters.
 *
 * @private
 * @param {string} text - Text to clean
 * @returns {string} Cleaned text with normalized characters
 */
function cleanUnicodeArtifacts_(text) {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[\u2018\u2019\u2032\u02BC]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u00A0/g, ' ')
    // Replacement character, zero-width space and byte order mark
    .replace(/[\uFFFD\u200B\uFEFF]/g, '');
}

/**
 * Cleans up plain text conversion artifacts from Gmail's getPlainBody():
 * leftover HTML entities, and links written as "text <url>".
 *
 * @private
 * @param {string} text - Text with potential conversion artifacts
 * @returns {string} Cleaned text
 */
function cleanPlainTextArtifacts_(text) {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    // "573-442-1838 <5734421838>" -> "573-442-1838"
    .replace(/(\d{3}[-.]?\d{3}[-.]?\d{4})[ \t]*<(?:tel:)?\d+>/g, '$1')
    // "user@example.com <mailto:user@example.com>" -> "user@example.com"
    .replace(/([a-zA-Z0-9._%+-]{1,64}@[a-zA-Z0-9.-]{1,255})[ \t]*<mailto:\1>/g, '$1')
    // "example.com <https://example.com>" -> the URL; other link text is kept
    .replace(/(\S{1,2000})[ \t]*<(https?:\/\/[^<>\s]+)>/g, (match, label, url) =>
      (isSameUrl_(label, url) ? url : `${label} ${url}`))
    // "<https://example.com>" -> "https://example.com"
    .replace(/<(https?:\/\/[^<>\s]+)>/g, '$1');
}

/**
 * Checks whether link text is just the URL, give or take the prefix.
 *
 * @private
 * @param {string} label - The link text
 * @param {string} url - The link's URL
 * @returns {boolean} True if they point to the same place
 */
function isSameUrl_(label, url) {
  const normalize = (value) => value.toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/$/, '');
  return normalize(label) === normalize(url);
}

/**
 * Rejoins lines that a mail program wrapped at 65 to 80 characters, and
 * reduces runs of blank lines to one. All other line breaks are kept.
 *
 * @private
 * @param {string} text - Text with potential soft line breaks
 * @returns {string} Text with wrapped lines rejoined
 */
function collapseSoftLineBreaks_(text) {
  const lines = text.split('\n').map((line) => line.trimEnd());
  const joined = lines.reduce((result, line, i) => {
    if (i > 0 && isWrappedLine_(lines[i - 1], line)) {
      return `${result} ${line.trim()}`;
    }
    return i === 0 ? line : `${result}\n${line}`;
  }, '');

  return joined.replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '').trimEnd();
}

/**
 * Checks whether a line break was added by wrapping. That is only likely if
 * the next word would not have fitted on the previous line.
 *
 * @private
 * @param {string} previous - The line before the break
 * @param {string} next - The line after the break
 * @returns {boolean} True if the lines belong together
 */
function isWrappedLine_(previous, next) {
  const trimmed = next.trim();
  if (trimmed === '' || previous.length > WRAPPED_LINE_MAX_) return false;

  const startsNewItem = REGEX_PATTERNS_.listMarker.test(trimmed) ||
    REGEX_PATTERNS_.headerLine.test(trimmed) ||
    trimmed.startsWith('>') || previous.trim().startsWith('>');
  const isGreetingOrSignOff = /^[A-Z][\w ]{0,30},$/.test(trimmed);
  const isIndented = /^\s{2,}/.test(next) && !REGEX_PATTERNS_.listMarker.test(previous.trim());
  if (startsNewItem || isGreetingOrSignOff || isIndented) return false;

  const firstWord = trimmed.split(/\s/)[0];
  return previous.length + 1 + firstWord.length > WRAPPED_LINE_MIN_ && previous.length > 0;
}
