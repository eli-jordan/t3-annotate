/**
 * The content script and the page's own JavaScript share only DOM events. Both directions carry
 * JSON strings, since objects do not cross between the two.
 */
export const CONTEXT_REQUEST = "t3-annotate:context-request";
export const CONTEXT_REPLY = "t3-annotate:context-reply";
