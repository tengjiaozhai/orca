const esbuild=require('esbuild')
const path=require('node:path')
const fs=require('node:fs')
const root=process.cwd()
// Stub only unrelated image/upload boundaries, never clipboard operations.
const stubs={
  '@/lib/files/drop/browser-attachment-files':['holdBrowserAttachmentFiles'],
  '@/components/editor/document-images/local-image-src-seed':['seedCommittedAttachmentImageBlob'],
  '@/runtime/rpc/environment-revisions/runtime-environment-revision':['captureRuntimeEnvironmentRequestRevision'],
  '../../../../../shared/native-chat/media-notes/generated-note-image-rows':['generatedNoteImageRowsDecode'],
  '@/lib/base64-bytes':['decodeBase64Bytes','encodeBase64Bytes'],
  '../../../../../shared/agent-session/agent-session-attachments':['agentSessionPastedImageName'],
  '../../../../../shared/identifiers/non-secure-context-uuid':['createNonSecureContextUuid'],
  '../agents/web-agent-session-attachment-upload':['saveClipboardImageAsWebAgentSessionAttachment'],
  '../../runtime/client/web-runtime-session':['requireActiveEnvironmentOrNull'],
  '../../../../../shared/clipboard/clipboard-image':['CLIPBOARD_IMAGE_MAX_BASE64_CHARS','CLIPBOARD_IMAGE_TOO_LARGE_ERROR','assertClipboardImageByteLengthWithinLimit','assertClipboardImageDimensionsWithinLimit','clipboardFormatsIncludeImage','clipboardImageThumbnailSize'],
  '@/lib/clipboard/images/image-blob-png':['blobToBase64','convertImageBlobToPng'],
  '../../runtime/client/web-runtime-calls':['callRuntimeEnvelope','callRuntimeResult']
}
esbuild.build({entryPoints:[path.join(__dirname,'browser-entry.ts')],outfile:process.argv[2],bundle:true,platform:'browser',format:'iife',nodePaths:[path.join(root,'node_modules')],plugins:[{name:'unrelated-image-upload-boundary',setup(b){
 b.onResolve({filter:/.*/},a=>{
  if(Object.hasOwn(stubs,a.path)) return {path:a.path,namespace:'stub'}
  if(a.path.startsWith('@/'))return{path:path.resolve(root,'src/renderer/src',a.path.slice(2)+'.ts')}
 });
 b.onLoad({filter:/.*/,namespace:'stub'},a=>({contents:stubs[a.path].map(x=>'export function '+x+'(){throw Error("unexpected image/upload call")}').join('\n')}))
}}]}).catch(e=>{console.error(e);process.exitCode=1})
