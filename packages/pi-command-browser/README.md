# @euoao/pi-command-browser

**English** · [简体中文](./README.zh-CN.md)

Find out which Pi extension owns a slash command, or see everything a plugin adds. `/commands` opens a searchable overlay in the current session. Close it to return to your prompt without adding the list to the conversation.

The list comes from `pi.getCommands()` and includes extension commands only. Pi's own TUI commands such as `/model`, prompt templates, and skills are not listed. The overlay controls are in English; optional translation applies only to command descriptions.

## Install

With Pi installed, run this in your terminal:

```sh
pi install npm:@euoao/pi-command-browser
```

In an existing Pi session, run `/reload`, then `/commands`.

| Action | Terminal command |
| --- | --- |
| Try once without changing Pi settings | `pi -e npm:@euoao/pi-command-browser` |
| Update | `pi update npm:@euoao/pi-command-browser` |
| Remove | `pi remove npm:@euoao/pi-command-browser` |

## Find a command

| In Pi | Result |
| --- | --- |
| `/commands` | Open the overview, grouped by plugin. |
| `/commands <keyword>` | Filter by plugin name, ignoring case. |
| `/commands-settings` | View translation status, configure or disable translation, or clear cached translations. |

**Know the command but not the plugin?** Open `/commands`, press `/`, type part of a command name or description, and press `Enter` to keep the results. Select a plugin and press `Enter` again to see **all** its commands, including those that did not match. Press `q` to return to the same search and scroll position.

### Browse subcommands

In the overview or plugin details, use `j` / `k` to select a command such as `/context`, and press `→` to see `usage`, `injections`, `config`, and their descriptions. Press `↓` to select `usage`, then `Enter` to close the overlay and put `/context usage` in the editor **without running it**.

`Space` toggles the selected command. `a` expands all matching commands, then collapses them on the next press. During a batch, press `a` to cancel and collapse. Lookups run four at a time and successful results (including empty ones) are reused until you close the overlay. Search includes expanded suggestions.

Pi doesn't distinguish subcommands from other arguments. Before display, search or translation, the browser skips file suggestions triggered by `@`, values containing `/` or `\`, and values starting with `npm:` or `git:`. This hides legitimate subcommands containing slashes too, while plain arguments such as `dev` remain visible. Pi's editor completions are unchanged. Commands without empty-prefix completions won't show any subcommands.

### Controls

| Key | Overview | Plugin details |
| --- | --- | --- |
| `j` / `k` or `↓` / `↑` | Select a plugin heading, command or suggestion | Select a command or suggestion |
| `Space` | Toggle the selected command | Same |
| `a` | Expand / collapse all matches, or cancel and collapse | Within this plugin only |
| `←` / `h` | Collapse suggestions or cancel lookup | Collapse suggestions or cancel lookup |
| `→` / `l` | Expand suggestions inline | Expand suggestions |
| `Enter` | Open details on a heading; otherwise fill the editor | Fill the editor with the selected command |
| `PgUp` / `PgDn` | Page through results | Page through commands |
| `/` | Search the listed plugins | Search this plugin |
| `q` | Close the overlay | Return to the overview |
| `t` | Translate missing descriptions or toggle translations | Within this plugin only |
| `r` | Force a fresh translation | Retranslate this plugin only |

Search matches plugin names, command names, descriptions, and translations already loaded in the overlay. While typing, letter shortcuts insert text. `Enter` keeps the filter and resumes navigation. `Esc` clears the search first; with no active search it goes back or closes the overlay. In fullscreen mode, you can also click a plugin heading or scroll with the mouse wheel.

## Optional translation

Translation is **off by default**. Browsing and searching never require a model call.

1. Run `/commands-settings`, choose **Configure translation**, then select a model already available in Pi. This does not switch your chat model.
2. Enter a target language, for example `简体中文`, `English`, or `ja`.
3. Open `/commands` and press `t` to view translations. If expanding a command reveals untranslated descriptions, `t Translate missing` fills in only those gaps. Once translations are complete, `t` switches back to the originals. Use `r` or click **[r Retranslate]** to bypass the cache.

If a suggestion has no description, its display label is used as help text when it differs from the completion value. That help can be translated; the actual subcommand value stays visible and is unchanged when filled into the editor.

**To translate just one plugin, open its details first.** Searching inside the overlay only filters what you see. In the overview, translation covers every plugin included by the initial `/commands [filter]` command.

The selected model receives descriptions, not your conversation, search terms, or plugin paths. Expanding a command never triggers translation. When you turn on translation or press `r` in either view, descriptions of expanded suggestions are included. These may contain dynamic data; both the original help text and translations are saved in the local cache. Provider charges may apply. If a request fails, existing cached translations are preserved.

| File under `~/.pi/agent/pi-command-browser/` | Contents |
| --- | --- |
| `settings.json` | Enabled state, provider, model, and target language |
| `translations/` | Original descriptions and translations, grouped by plugin and target language |

If you use a custom Pi agent directory, the plugin stores its data in `<agent-dir>/pi-command-browser/`.

The cache survives restarts, including subcommand help supplied in labels. Entries are matched by plugin, target language, command value, and original text. Switching providers or models reuses existing translations; legacy model-specific caches are merged automatically on first use. `t` requests only new or changed descriptions; unexpanded arguments keep their cached translations. `r` refreshes the current scope using the currently selected model. Each cache hit refreshes the file's last-used time.

Opening the `/commands` overlay checks the cache at most once every 24 hours. It removes a file only if **it has been unused for more than 30 days and its plugin is absent from the session's full list of extension commands**. Filtering by plugin name does not affect cleanup. Loaded plugins keep their translations across all target languages.

In `/commands-settings`, choose **Turn off translation** to disable translation without deleting the cache. Choose **Clear translation cache** and confirm to clear translations for all plugins and languages (including legacy model-specific caches) without changing settings. Translating again may incur model charges. Press `Esc` to cancel.

### Troubleshooting

The footer shows the failure reason. No diagnostic log is written, and raw provider errors and model responses are not shown.

| Footer message | What to check |
| --- | --- |
| `Model not found` | Run `/commands-settings` and select an available model. |
| `Model request failed` | Try the same model in Pi. Check credentials, endpoint, network, and quota. |
| `Translation timed out` or `Model output truncated` | Try one plugin at a time from its detail panel. |
| `Invalid model JSON` or `Invalid translation entries` | Retry on one plugin. If it keeps failing, select another model. |
| `Cache read failed` or `Cache write failed` | Check the permissions and free space for `translations/`. If only the write failed, translations are visible but may not survive a restart. |

## Local development

```sh
git clone https://github.com/Euoao/pi-extensions.git
cd pi-extensions/packages/pi-command-browser
npm test           # Run the tests with Node.js 24
pi -e .            # Try the local source for one session
```

Tests use temporary directories and a mock translation model. No API key is required. The overlay integration test is skipped unless both Pi peer dependencies are installed.
