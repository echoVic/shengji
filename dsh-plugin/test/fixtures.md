# Test fixture parity with `contracts/fixtures/`

Checked on 2026-12-15 against the canonical recorder fixtures (which were not modified):

| local helper default | canonical file | result |
| --- | --- | --- |
| `audioManifest()` | `contracts/fixtures/manifest-meeting-v1.json` | identical on every field (JSON deep equality) |
| `textManifest()` | `contracts/fixtures/manifest-idea-text-v1.json` | identical on every field (JSON deep equality) |
| `libraryDoc()` | `contracts/fixtures/library-ready-v1.json` | identical on every field (JSON deep equality) |

`audioManifest(overrides)`, `textManifest(overrides)` and `libraryDoc(overrides)` shallow-merge top-level overrides onto a fresh deep clone so tests never mutate fixture state. `transcriptDoc()` and `analysisDoc()` have no canonical JSON fixture; they follow the frozen v1 contract quick reference in the plugin plan.
