// CommonJS entry for drivers that `require` the Electron main (Playwright's electron loader):
// main.mjs uses top-level await, which cannot be required synchronously.
import('./main.mjs').catch(error => {
  console.error(error)
  process.exit(1)
})
