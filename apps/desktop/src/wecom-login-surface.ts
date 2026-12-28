/** Presentation override for the WeCom-hosted sign-in document shown inside the authorization view. */

/**
 * Styles only the provider's standalone SSO page (`body.wwLogin_standalone`); other authorization documents are unaffected.
 * The page ships a 480px card with a 120px top offset and an absolutely positioned footer. In the authorization rectangle
 * that layout scrolls and pushes the QR card below the fold. These rules center the QR card, drop the heading, description
 * and footer while a QR code is displayed, and scale the desktop quick-confirm card until its buttons fit.
 * Declarations use `!important` at the user origin because the provider stylesheet is not under our control.
 * Class names come from the provider's current template; a provider redesign requires revisiting these selectors.
 */
export const WECOM_LOGIN_SURFACE_CSS = `
html:has(body.wwLogin_standalone :is(.wwLogin_qrcode_box, .wwLogin_quick_confirm)),
body.wwLogin_standalone:has(.wwLogin_qrcode_box, .wwLogin_quick_confirm) { overflow: hidden !important; background: transparent !important; }
body.wwLogin_standalone:has(.wwLogin_qrcode_box, .wwLogin_quick_confirm) #__nuxt { padding: 0 !important; width: 100% !important; height: auto !important; }
body.wwLogin_standalone:has(.wwLogin_qrcode_box, .wwLogin_quick_confirm) .wwLogin_frame { display: flex !important; justify-content: center !important; align-items: center !important; box-sizing: border-box !important; width: 100% !important; height: 100vh !important; min-height: 0 !important; padding: 0 !important; }
body.wwLogin_standalone:has(.wwLogin_qrcode_box) .wwLogin_frame_footer { display: none !important; }
body.wwLogin_standalone:has(.wwLogin_qrcode_box) .wwLogin_panel { margin: 0 !important; width: auto !important; height: auto !important; flex: none !important; }
body.wwLogin_standalone:has(.wwLogin_qrcode_box) .wwLogin_content,
body.wwLogin_standalone:has(.wwLogin_qrcode_box) .wwLogin_qrcode { width: auto !important; height: auto !important; display: flex !important; justify-content: center !important; }
body.wwLogin_standalone:has(.wwLogin_qrcode_box) .wwLogin_panel_header,
body.wwLogin_standalone:has(.wwLogin_qrcode_box) .wwLogin_qrcode_head,
body.wwLogin_standalone:has(.wwLogin_qrcode_box) .wwLogin_qrcode_desc { display: none !important; }
body.wwLogin_standalone:has(.wwLogin_quick_confirm):not(:has(.wwLogin_qrcode_box)) .wwLogin_panel { transform: scale(0.76) !important; transform-origin: center center !important; }
`
