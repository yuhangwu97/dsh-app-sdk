// Production integration point. Keep credentials outside the image.
// Replace this file with your own host functions. See docs/studio-deploy/.
// export function access({ tenant }) {
//   return { authenticate, authenticateApp, allow, studio, providers }
// }
export function access() {
  throw Error('Configure your enterprise session and entitlement services before production startup.')
}
