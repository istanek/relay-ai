/** Only the authenticated app server receives this bridge, never page scripts. */
export function windowControls(window, { hyprland = false, name = 'Relay AI' } = {}) {
  return {
    state: () => ({ available: !window.isDestroyed(), name, maximized: hyprland ? window.isFullScreen() : window.isMaximized(),
      minimizeHides: hyprland }),
    action(action) {
      if (window.isDestroyed()) throw new Error('The window is closed.');
      if (action === 'minimize') {
        // Hyprland has no minimized state. Hide keeps tasks/model running; the
        // tray and existing single-instance launcher both restore this window.
        if (hyprland) window.hide(); else window.minimize();
      } else if (action === 'maximize') {
        if (hyprland) window.setFullScreen(!window.isFullScreen());
        else if (window.isMaximized()) window.unmaximize(); else window.maximize();
      } else if (action === 'close') {
        setTimeout(() => { if (!window.isDestroyed()) window.close(); }, 100);
      } else throw new Error('Unknown window action.');
      return this.state();
    },
  };
}
