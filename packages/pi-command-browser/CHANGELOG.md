# Changelog

## [0.2.2]

### Fixed

- Persist subcommand and argument translations across overlay reopening and Pi restarts.
- Reuse cached translations when changing providers or models; forced retranslation uses the currently selected model.

### Notes

- Cache entries are now grouped by plugin and target language. Previous model-specific caches are not reused, so the first translation after upgrading may incur provider charges.
- Dynamic completion help originals and translations are saved locally and can be cleared in `/commands-settings`.

## [0.2.1]

### Fixed

- Translate subcommand help supplied in completion labels when no description is provided, while preserving command values and editor insertion.

## [0.2.0]

### Added

- Browse and search subcommands inline or in plugin details, and fill commands into the editor without executing them.
- Toggle individual expansion with Space and expand or collapse all visible commands with `a`.

### Fixed

- Translate missing descriptions in expanded subcommands before switching back to originals.
- Exclude file paths and resource identifiers from argument browsing.
