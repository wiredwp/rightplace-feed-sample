# Sorting Game

An app made in RightPlace.

This folder is a RightPlace app (`@wiredwp/sorting-game`). Read the `build-in-app`
agent skill before changing it.

- The page is `page/index.tsx`; it exports `mount(container, ctx)`. Save changes
  while the Workshop is open to build and update the Applet.
- If using the shipped Rust backend template, edit `backend/lib.rs` or
  `backend/methods/<verb>.rs`; each method file exports `pub fn call`.
  Declare matching methods, scopes and schemas in `applet.json`.
- RightPlace manages the Rust toolchain. No manual toolchain installation,
  PATH configuration or compiler selection in the UI is needed.
- Existing AssemblyScript backends remain supported.
- `applet.json` is the only source of methods, scopes and schemas.
- Commit at working checkpoints; RightPlace never commits for you after the first commit.
