import {lstat,realpath,readdir,readlink,mkdir,symlink} from 'node:fs/promises';
import {join,resolve,relative,isAbsolute,sep,dirname} from 'node:path';
import {createRequire} from 'node:module';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const execute=promisify(execFile);
const demand=(ok,code)=>{if(!ok)throw Object.assign(new Error(code),{safeCode:code});};
const inside=(root,path)=>{const rel=relative(root,path);return rel!==''&&!isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+sep);};
const safeEnvironment=(original=process.env)=>Object.fromEntries(['PATH','HOME','USER','LOGNAME','TMPDIR','LANG','LC_ALL'].filter(k=>typeof original[k]==='string').map(k=>[k,original[k]]));
async function dependencyCommand(exe,args,cwd,code){
  try{return (await execute(exe,args,{cwd,env:safeEnvironment(),timeout:120000,killSignal:'SIGKILL',maxBuffer:8388608})).stdout;}
  catch{throw Object.assign(new Error(code),{safeCode:code});}
}
export async function assertHistoricalDependencyPath(checkout,path){
  demand(inside(await realpath(checkout),await realpath(path)),'MATERIAL_ARTIFACT_DEPENDENCY_ESCAPE');
  return path;
}
export async function prismaPaths(checkout){
  const requireApi=createRequire(join(checkout,'apps/api/package.json'));
  const client=requireApi.resolve('@prisma/client/package.json');
  const generated=createRequire(client).resolve('.prisma/client/default');
  const cli=join(dirname(requireApi.resolve('prisma/package.json')),'build/index.js');
  return {client,generated,cli,schema:join(dirname(generated),'schema.prisma')};
}
// Mirror the pnpm topology, not the installed dependency bytes. Only the two
// virtual packages which own Prisma generation state are physically copied.
// All ordinary packages remain the already-installed audited CI dependencies.
export async function copyHistoricalArtifactDependencies(root,checkout){
  const active=await realpath(root),target=await realpath(checkout);
  demand(active!==target&&!inside(active,target)&&!inside(target,active),'MATERIAL_ARTIFACT_DEPENDENCY_ESCAPE');
  const store=join(active,'node_modules','.pnpm'),historicalStore=join(target,'node_modules','.pnpm');
  demand(await realpath(store)===store,'MATERIAL_ARTIFACT_DEPENDENCY_LAYOUT');
  const current=await prismaPaths(active);
  const virtual=async path=>{
    const actual=await realpath(path);
    demand(inside(store,actual),'MATERIAL_ARTIFACT_DEPENDENCY_LAYOUT');
    const [name,modules]=relative(store,actual).split(sep);
    demand(name&&modules==='node_modules','MATERIAL_ARTIFACT_DEPENDENCY_LAYOUT');
    return name;
  };
  const clientPackage=await virtual(current.client),cliPackage=await virtual(current.cli);
  demand(clientPackage!==cliPackage&&await virtual(current.generated)===clientPackage&&await virtual(current.schema)===clientPackage,'MATERIAL_ARTIFACT_DEPENDENCY_LAYOUT');
  const owned=new Set([clientPackage,cliPackage]);
  const fresh=async dir=>{
    const existing=await lstat(dir).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
    demand(existing===null,'MATERIAL_ARTIFACT_DEPENDENCY_DESTINATION_EXISTS');
    await mkdir(dir);
  };
  // Preserve only relative pnpm links which stay in the corresponding tree.
  // In shallow module directories, scopes are containers, not packages.
  const mirror=async(source,dest)=>{
    demand((await lstat(source)).isDirectory(),'MATERIAL_ARTIFACT_DEPENDENCY_LAYOUT');
    for(const entry of await readdir(source,{withFileTypes:true})){
      const from=join(source,entry.name),to=join(dest,entry.name);
      if(from===store)continue;
      if(entry.isSymbolicLink()){
        const link=await readlink(from);
        demand(!isAbsolute(link)&&inside(active,resolve(dirname(from),link)),'MATERIAL_ARTIFACT_DEPENDENCY_ESCAPE');
        demand(inside(target,resolve(dirname(to),link)),'MATERIAL_ARTIFACT_DEPENDENCY_ESCAPE');
        await symlink(link,to);
      }else if(entry.isDirectory()&&entry.name.startsWith('@')){
        await fresh(to);await mirror(from,to);
      }else if(entry.isDirectory()){
        // Mutable build caches and executable shims are not needed by direct
        // compiler/CLI invocations. Keep those scratch-local if created.
        if(!entry.name.startsWith('.'))await symlink(from,to,'dir');
      }else if(entry.isFile()&&!entry.name.startsWith('.'))await symlink(from,to,'file');
      else demand(entry.isFile(),'MATERIAL_ARTIFACT_DEPENDENCY_LAYOUT');
    }
  };
  for(const sub of ['','apps/api','apps/web']){
    const source=join(active,sub,'node_modules'),dest=join(target,sub,'node_modules');
    await fresh(dest);await mirror(source,dest);
  }
  await fresh(historicalStore);
  for(const entry of await readdir(store,{withFileTypes:true})){
    const from=join(store,entry.name),to=join(historicalStore,entry.name);
    if(owned.has(entry.name)){
      demand(entry.isDirectory(),'MATERIAL_ARTIFACT_DEPENDENCY_LAYOUT');
      await dependencyCommand('cp',process.platform==='linux'?['-a','--reflink=auto','--',from,to]:['-a',from,to],target,'MATERIAL_ARTIFACT_DEPENDENCY_COPY_FAILED');
      const links=await dependencyCommand('find',[to,'-type','l','-print0'],target,'MATERIAL_ARTIFACT_DEPENDENCY_SCAN_FAILED');
      for(const path of links.split('\0').filter(Boolean)){
        const link=await readlink(path);
        demand(!isAbsolute(link)&&inside(target,resolve(dirname(path),link)),'MATERIAL_ARTIFACT_DEPENDENCY_ESCAPE');
      }
    }else if(entry.name==='node_modules'){
      await fresh(to);await mirror(from,to);
    }else if(entry.isDirectory())await symlink(from,to,'dir');
    else if(entry.isFile())await symlink(from,to,'file');
    else demand(false,'MATERIAL_ARTIFACT_DEPENDENCY_LAYOUT');
  }
  const historical=await prismaPaths(target);
  for(const key of Object.keys(current)){
    await assertHistoricalDependencyPath(target,historical[key]);
    demand(relative(active,await realpath(current[key]))===relative(target,await realpath(historical[key])),'MATERIAL_ARTIFACT_DEPENDENCY_LAYOUT');
    const original=await lstat(current[key]),copy=await lstat(historical[key]);
    demand(original.dev!==copy.dev||original.ino!==copy.ino,'MATERIAL_ARTIFACT_DEPENDENCY_SHARED_INODE');
  }
  return historical;
}
export async function sharedCompiler(root,checkout,path){
  const active=await realpath(root),historical=await realpath(checkout);
  const a=createRequire(join(active,path,'package.json')),b=createRequire(join(historical,path,'package.json'));
  const name=path==='apps/api'?'typescript/bin/tsc':'vite/package.json';
  const original=await realpath(a.resolve(name)),copied=await realpath(b.resolve(name));
  demand(inside(active,original)&&original===copied,'MATERIAL_ARTIFACT_TOOLCHAIN_CHANGED');
  return path==='apps/api'?copied:join(dirname(copied),'bin/vite.js');
}
