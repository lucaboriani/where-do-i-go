# ConfirmDialog

## native-dialog
Native `<dialog>` gives the focus trap, top layer, inert background and Esc for free, with no
Radix. `showModal()` is imperative, so an effect mirrors the `open` prop.

## focus
`showModal()` focuses the first focusable element, but we focus Cancel explicitly after it so a
destructive confirm is never the default, whatever the browser or markup order does.

## cancel-and-close
Esc fires `cancel` then `close`; Chrome's close-watcher may fire `close` alone. Both call
`onCancel` while `open` is true, guarded by a ref so it runs once per opening. A `close` caused
by the prop going false is ignored because `open` is already false.
