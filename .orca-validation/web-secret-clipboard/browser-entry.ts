import { writeWebSecretClipboardText, writeWebClipboardText } from '@/web/preload-api/clipboard/web-clipboard-api'
Object.assign(window,{__secretProbe:{writeWebSecretClipboardText,writeWebClipboardText}})
