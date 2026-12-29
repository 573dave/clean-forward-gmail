# Clean Forward - Gmail Add-on

**Transform messy email threads into beautifully formatted, chronological conversations.**

Clean Forward is a Gmail add-on that strips quoted text, reply headers, and signatures from email threads, then presents them in a clean, timeline-style format. Perfect for forwarding long conversations without the clutter.

![Version](https://img.shields.io/badge/version-2.1.0-blue.svg)
![License](https://img.shields.io/badge/license-MIT-green.svg)
![Google Apps Script](https://img.shields.io/badge/Google%20Apps%20Script-V8-yellow.svg)

## ✨ Features

- **Smart Quote Removal**: Automatically strips quoted text, reply headers, and email signatures
- **Timeline View**: Beautiful, chronological display with visual timeline dots
- **Participant Summary**: Shows all unique participants in the conversation
- **Attachment De-duplication**: Collects attachments and pasted images without duplicates
- **Keeps Private Text Private**: Leaves out unsent drafts and messages in the trash
- **URL Linkification**: Automatically converts URLs to clickable links
- **Clean Formatting**: Preserves lists, structure, and intentional formatting
- **One-Click Access**: Opens draft directly from the add-on
- **Modern Design**: Professional, readable layout with consistent styling

## 📸 Screenshots

### Before
Cluttered email with quoted text, reply headers, and signatures taking up most of the space.

### After
Clean, timeline-style conversation showing only the important content from each participant.

## 🚀 Installation

No command line or extra software needed. You create a script in your own Google account and paste in two files.

1. **Create a new script**
   - Go to [script.new](https://script.new) and sign in with the Google account you use for Gmail
   - Click "Untitled project" and rename it to "Clean Forward"

2. **Paste in the code**
   - Open [`src/Code.gs`](src/Code.gs) and copy the whole file (on GitHub, use the "Copy raw file" button)
   - In the Apps Script editor, open `Code.gs`, delete what's there and paste
   - Save with `Ctrl+S` (Windows/Linux) or `Cmd+S` (Mac)

3. **Show the hidden `appsscript.json` file**
   - Apps Script hides this file by default, so you won't see it in the file list yet
   - Click the gear icon (Project Settings) in the left sidebar
   - Check **Show "appsscript.json" manifest file in editor**
   - Click the `< >` icon (Editor) to go back. `appsscript.json` is now in the file list

4. **Paste in the manifest** (this is what makes the script a Gmail add-on)
   - Open `appsscript.json` in the editor
   - Replace its contents with [`src/appsscript.json`](src/appsscript.json)
   - If you aren't in US Central time, change `America/Chicago` to [your time zone](https://en.wikipedia.org/wiki/List_of_tz_database_time_zones), such as `Europe/London`, so message times are correct
   - Save

5. **Install it**
   - Click "Deploy" → "Test deployments"
   - Click "Install", then "Done"

6. **Open it in Gmail**
   - Refresh [Gmail](https://mail.google.com) and open any email
   - Click the "Clean Forward" icon in the right sidebar and authorize it when asked
   - If Google warns that it hasn't verified the app, that's because this is your own private copy. Click "Advanced", then "Go to Clean Forward"

### Updating

Paste the latest `Code.gs` over your copy and save. If `appsscript.json` has changed too, paste that in again and set your time zone.

## 💡 Usage

1. **Open any email thread in Gmail**
2. **Click the "Clean Forward" icon** in the sidebar
3. **Click "Create clean forward draft"**
4. **Click "View Draft"** to open your cleaned-up email
5. **Edit and send** as needed!

The add-on will:
- Remove all quoted text and reply headers
- Sort messages chronologically (oldest to newest)
- Display each message in a clean card format
- Include a participant summary at the top
- Attach each file and pasted image once
- Leave out unsent drafts and trashed messages
- Tell you if anything was left off, such as files over Gmail's size limit
- Convert URLs to clickable links

## 🏗️ Architecture

### Core Components

- **`buildAddOn(e)`**: Entry point that builds the Gmail sidebar UI
- **`createCleanForwardFromContext(e)`**: Main action handler for draft creation
- **`openCreatedDraft(e)`**: Opens the finished draft in Gmail
- **`stripQuotedText_(plainBody)`**: Core text cleaning engine
- **`createCleanForwardDraftFromThread_(thread)`**: Processes thread and generates HTML
- **`collectAttachments_(messages)`**: Picks the files to attach
- **`collapseSoftLineBreaks_(text)`**: Rejoins wrapped lines and keeps other line breaks

### Text Processing Pipeline

1. **Unicode Normalization**: `cleanUnicodeArtifacts_`
2. **Plain Text Cleanup**: `cleanPlainTextArtifacts_`
3. **Quote Detection**: `stripQuotedText_` removes only text it clearly recognizes
4. **Structure Preservation**: `collapseSoftLineBreaks_`
5. **HTML Generation**: `textToHtml_` with URL linkification

## 🎨 Customization

### Styling

The HTML output uses inline styles for maximum compatibility. To customize the appearance, edit the CSS in `buildConversationHtml_()` and `buildMessageHtml_()`:

- **Colors**: Modify the color hex codes (e.g., `#2563eb` for blue accent)
- **Fonts**: Change the `font-family` stack
- **Spacing**: Adjust `padding` and `margin` values
- **Timeline**: Customize the dot size and color in `buildMessageHtml_()`

### Quote Detection

To add custom quote patterns, update the `REGEX_PATTERNS_` object:

```javascript
const REGEX_PATTERNS_ = {
  // Add your custom pattern
  customPattern: /^your regex here$/i,
  // ... existing patterns
};
```

Then add detection logic in `stripQuotedText_()`.

## 🔧 Development

### Project Structure

```
clean-forward-gmail/
├── src/
│   ├── Code.gs             # Main add-on code
│   └── appsscript.json     # Add-on manifest
├── test/                   # Automated tests
├── .gitignore              # Git ignore rules
├── LICENSE                 # MIT License
├── README.md               # This file
└── CONTRIBUTING.md         # Contribution guidelines
```

### Testing

Run the automated tests with [Node.js](https://nodejs.org) 20 or newer. There is nothing to install:

```bash
node --test
```

Then try your changes in Gmail:

1. Edit `Code.gs` in the Apps Script editor and save
2. Refresh Gmail and open an email thread
3. If something goes wrong, check "Executions" in the left sidebar of the Apps Script editor
4. Copy your finished changes back to `src/Code.gs` before you commit

### Optional: use clasp

If you'd rather edit locally, Google's [clasp](https://github.com/google/clasp) command-line tool can upload the files for you.

```bash
npm install -g @google/clasp
clasp login
```

Turn on the Apps Script API in your [Apps Script settings](https://script.google.com/home/usersettings). Then create a file named `.clasp.json` in the repository folder, using the Script ID from **Project Settings** in your Apps Script project:

```json
{
  "scriptId": "YOUR_SCRIPT_ID",
  "rootDir": "src",
  "scriptExtensions": [".gs"]
}
```

Run `clasp push` to upload your changes. This replaces the code in that Apps Script project. `.clasp.json` is ignored by Git, so your Script ID stays out of commits.

## 🤝 Contributing

Contributions are welcome! Please see [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines.

### Areas for Improvement

- [ ] Optional LLM integration for even smarter cleaning
- [ ] Customizable styling via user preferences
- [ ] Support for multiple languages
- [ ] Thread summarization for very long conversations
- [ ] Export to other formats (Markdown, PDF)

## 📋 Requirements

- Google Workspace account (personal Gmail works too)
- Gmail enabled
- Google Apps Script access

### OAuth Scopes

The add-on requires the following scopes:
- `gmail.addons.execute` - Run as a Gmail add-on
- `gmail.readonly` - Read email threads
- `gmail.compose` - Create draft emails
- `gmail.addons.current.action.compose` - Open the draft from the sidebar

## 🐛 Known Issues

- Very long threads (100+ messages) may take a few seconds to process
- Quoted text from some mail programs, and in languages other than English, may not be recognized. It stays in the draft for you to delete
- If a thread starts with a reply, older messages that exist only as quoted text in it are removed
- Pasted images are attached rather than shown in place. Images under 5 KB, usually signature logos, are left out
- Files that would take the draft over Gmail's 25 MB limit are left off and named in the sidebar
- Gmail shortens messages over about 100 KB and shows a "View entire message" link
- Attachments are de-duplicated by name and size, not by content

## 📜 License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

## 👤 Author

**573dave**

- GitHub: [@573dave](https://github.com/573dave)

## 🙏 Acknowledgments

- Built with [Google Apps Script](https://developers.google.com/apps-script)

## 📞 Support

If you encounter issues or have questions:

1. Check the [Issues](https://github.com/573dave/clean-forward-gmail/issues) page
2. Create a new issue with details about your problem
3. Include:
   - Steps to reproduce
   - Expected vs actual behavior
   - Screenshot if applicable
   - Any error shown under "Executions" in the Apps Script editor

---

**Made with ❤️ for everyone tired of forwarding messy email threads**
