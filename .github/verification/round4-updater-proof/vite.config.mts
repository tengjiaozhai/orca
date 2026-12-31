import {defineConfig,mergeConfig} from 'vite'
import webConfig from '../orca-round4-i18n/config/vite.web.config.ts'
import {resolve,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
const proofRoot=dirname(fileURLToPath(import.meta.url))
export default mergeConfig(webConfig,defineConfig({root:proofRoot,base:'/',cacheDir:resolve(proofRoot,'.vite-cache'),server:{host:'127.0.0.1',port:48729,strictPort:true,fs:{allow:[resolve(process.cwd()),proofRoot]}},optimizeDeps:{entries:[resolve(proofRoot,'index.html')]}}))
