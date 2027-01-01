// Resolver for the source checkout. The installed command uses a compiled runtime.
import {fileURLToPath, pathToFileURL} from "node:url";
import {resolve as abs} from "node:path";
const root=fileURLToPath(new URL("../",import.meta.url));
export async function resolve(specifier,context,nextResolve){
 if(specifier.startsWith("@/"))specifier=pathToFileURL(abs(root,specifier.slice(2))).href;
 try{return await nextResolve(specifier,context)}
 catch(error){
  if(error.code!=="ERR_MODULE_NOT_FOUND"||(!specifier.startsWith(".")&&!specifier.startsWith("file:")))throw error;
  return nextResolve(specifier+".ts",context);
 }
}
