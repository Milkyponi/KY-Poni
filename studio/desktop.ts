import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

type Callback<T> = (value: T) => void
function subscribe<T>(channel: string, callback: Callback<T>) {
  const pending = listen<T>(channel, event => callback(event.payload))
  return () => pending.then(stop => stop())
}

// Only the native top-level Studio receives a per-launch key. Theme scripts
// run in an iframe on a different origin, with no native permissions.
const context = window as Window & { __KY_STUDIO__?: string }
const key = context.__KY_STUDIO__
delete context.__KY_STUDIO__
if (key && window === window.top && location.pathname === '/') {
  Object.defineProperty(window, 'kyDesktop', {value: Object.freeze({
    invoke: (op:string, data:unknown = {}) => invoke('studio', {op, data, key}),
    onState: (cb: Callback<object>) => subscribe('ky:state', cb),
    onProfile: (cb: Callback<string>) => subscribe('ky:profile', cb),
    onVisibility: (cb: Callback<boolean>) => subscribe('ky:visibility', cb)
  })})
}
