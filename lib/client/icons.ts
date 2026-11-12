/**
 * One set of glyphs, named by the server on each step event so the trail of
 * what the model reached for carries the right shape.
 *
 * Single paths on a 24x24 grid: no icon package, no network request, and they
 * inherit fill from the element around them.
 */
export const ICONS = {
  pencil: "M3 17.3V21h3.7L17.6 10.1l-3.7-3.7L3 17.3Zm17.7-10a1 1 0 0 0 0-1.4l-2.6-2.6a1 1 0 0 0-1.4 0l-2 2 3.7 3.7 2.3-1.7Z",
  email:
    "M3 6.5A1.5 1.5 0 0 1 4.5 5h15A1.5 1.5 0 0 1 21 6.5v11a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5v-11Zm1.8.5 7.2 5.2L19.2 7H4.8Z",
  folder:
    "M4 6.4A1.6 1.6 0 0 1 5.6 4.8h3.8l2 2h7A1.6 1.6 0 0 1 20 8.4v9.2a1.6 1.6 0 0 1-1.6 1.6H5.6A1.6 1.6 0 0 1 4 17.6V6.4Z",
  // Cloud with a folder across its lower right, as two subpaths in one d.
  drive:
    "M7.4 15.2a3.8 3.8 0 0 1-.25-7.58 4.8 4.8 0 0 1 9.1 1.05 3.3 3.3 0 0 1 .3 6.53H7.4Z M11.4 12.6h3.3l1.1 1.2h5.1a1 1 0 0 1 1 1v5.1a1 1 0 0 1-1 1h-9.5a1 1 0 0 1-1-1v-6.3a1 1 0 0 1 1-1Z",
  calendar:
    "M7 3v2H5.5A1.5 1.5 0 0 0 4 6.5v13A1.5 1.5 0 0 0 5.5 21h13a1.5 1.5 0 0 0 1.5-1.5v-13A1.5 1.5 0 0 0 18.5 5H17V3h-2v2H9V3H7Zm11 7v9H6v-9h12Z",
  docs: "M6 2.5h7.5L19 8v13.5H6V2.5Zm7 1.6V8.5h4.4L13 4.1ZM8.5 12h7v1.6h-7V12Zm0 3.4h7V17h-7v-1.6Z",
  spreadsheet:
    "M4 4h16v16H4V4Zm1.8 1.8v3.1h5.3V5.8H5.8Zm7.1 0v3.1h5.3V5.8h-5.3Zm-7.1 4.9v3.1h5.3v-3.1H5.8Zm7.1 0v3.1h5.3v-3.1h-5.3Zm-7.1 4.9v2.6h5.3v-2.6H5.8Zm7.1 0v2.6h5.3v-2.6h-5.3Z",
  github:
    "M12 2.6a9.4 9.4 0 0 0-3 18.3c.5.1.6-.2.6-.5v-1.7c-2.6.6-3.2-1.2-3.2-1.2-.4-1.1-1-1.4-1-1.4-.9-.6 0-.6 0-.6 1 .1 1.5 1 1.5 1 .9 1.5 2.3 1.1 2.8.8.1-.6.3-1.1.6-1.3-2.1-.2-4.2-1-4.2-4.5 0-1 .3-1.8.9-2.5-.1-.2-.4-1.1.1-2.4 0 0 .8-.2 2.6.9a8.9 8.9 0 0 1 4.7 0c1.8-1.1 2.6-.9 2.6-.9.5 1.3.2 2.2.1 2.4.6.7.9 1.5.9 2.5 0 3.5-2.1 4.3-4.2 4.5.3.3.6.9.6 1.8v2.6c0 .3.2.6.7.5A9.4 9.4 0 0 0 12 2.6Z",
  photo:
    "M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5v-13Zm1.8.3v9.4l3.4-3.4 3 3 3-3 2.9 2.9V5.8H5.8ZM9 7.4a1.4 1.4 0 1 1 0 2.8 1.4 1.4 0 0 1 0-2.8Z",
  // A cone and two arcs, for reading an answer out loud; and the square that stops it.
  speaker:
    "M4 9.4h3.4L12.6 5v14l-5.2-4.4H4V9.4Z M15.6 8.6a4.8 4.8 0 0 1 0 6.8l1.3 1.3a6.6 6.6 0 0 0 0-9.4l-1.3 1.3Z M18.2 6a8.4 8.4 0 0 1 0 12l1.3 1.3a10.2 10.2 0 0 0 0-14.6L18.2 6Z",
  stop: "M6.5 6.5h11v11h-11v-11Z",
  // A capsule and the arc it sits in, as two subpaths: the composer's dictation button.
  microphone:
    "M12 2.8a3 3 0 0 1 3 3v6.1a3 3 0 0 1-6 0V5.8a3 3 0 0 1 3-3Z M5.4 10.9v1a6.6 6.6 0 0 0 5.7 6.54V21.2H8.6V23h6.8v-1.8h-2.5v-2.76A6.6 6.6 0 0 0 18.6 11.9v-1h-1.8v1a4.8 4.8 0 0 1-9.6 0v-1H5.4Z",

  /* Steps only, below. */
  list: "M4 6h2.4v2.4H4V6Zm4.4 0H20v2.4H8.4V6ZM4 10.8h2.4v2.4H4v-2.4Zm4.4 0H20v2.4H8.4v-2.4ZM4 15.6h2.4V18H4v-2.4Zm4.4 0H20V18H8.4v-2.4Z",
  search:
    "M10.6 3.4a7.2 7.2 0 0 1 5.66 11.66l4.34 4.34-1.2 1.2-4.34-4.34A7.2 7.2 0 1 1 10.6 3.4Zm0 1.8a5.4 5.4 0 1 0 0 10.8 5.4 5.4 0 0 0 0-10.8Z",
  draft:
    "M5 3.5h8.2L19 9.3v11.2H5V3.5Zm7.6 1.7v4.2h4.2l-4.2-4.2ZM7.6 12h8.8v1.6H7.6V12Zm0 3.4h8.8V17H7.6v-1.6Z",
  spark:
    "M12 2.6l1.9 5.9 5.9 1.9-5.9 1.9L12 18.2l-1.9-5.9-5.9-1.9 5.9-1.9L12 2.6Zm6.6 11.4.85 2.65 2.65.85-2.65.85-.85 2.65-.85-2.65-2.65-.85 2.65-.85.85-2.65Z",
  chart:
    "M4 19.4V4h1.8v13.6H20v1.8H4Zm3.6-3.6V10h2.2v5.8H7.6Zm4.4 0V6.4h2.2v9.4H12Zm4.4 0V12.6h2.2v3.2h-2.2Z",
  // A ring, a meridian and the equator; the holes run the other way round, so the default nonzero fill leaves them open.
  globe:
    "M12 3a9 9 0 0 1 0 18a9 9 0 0 1 0-18Z M12 4.6a7.4 7.4 0 0 0 0 14.8a7.4 7.4 0 0 0 0-14.8Z M12 4.4a4 7.6 0 0 1 0 15.2a4 7.6 0 0 1 0-15.2Z M12 4.4a2.5 7.6 0 0 0 0 15.2a2.5 7.6 0 0 0 0-15.2Z M4.2 11.2h15.6v1.6H4.2Z",
} as const;

export type IconName = keyof typeof ICONS;
