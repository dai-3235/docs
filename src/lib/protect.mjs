export const DEFAULT_PASSWORD = '000000'
const ITERATIONS = 200000

const toBase64 = (bytes) => {
  let text = ''
  for (const byte of new Uint8Array(bytes)) text += String.fromCharCode(byte)
  return btoa(text)
}

const fromBase64 = (text) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0))

async function deriveKey(password, salt, usage) {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: ITERATIONS, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    [usage],
  )
}

export async function encryptText(plain, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await deriveKey(password, salt, 'encrypt')
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plain))
  return { salt: toBase64(salt), iv: toBase64(iv), data: toBase64(data) }
}

export async function decryptText(payload, password) {
  const key = await deriveKey(password, fromBase64(payload.salt), 'decrypt')
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(payload.iv) }, key, fromBase64(payload.data))
  return new TextDecoder().decode(plain)
}
