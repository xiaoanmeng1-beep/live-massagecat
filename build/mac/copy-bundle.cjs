'use strict';
const fs=require('node:fs'),path=require('node:path');
function verifyBundleLinks(bundle){
  const root=fs.realpathSync(bundle),links=[];
  function visit(dir){
    for(const item of fs.readdirSync(dir,{withFileTypes:true})){
      const file=path.join(dir,item.name);
      if(item.isSymbolicLink()){
        const target=fs.readlinkSync(file);
        if(path.isAbsolute(target))throw Error('Absolute bundle link: '+path.relative(root,file));
        const resolved=fs.realpathSync(file),relative=path.relative(root,resolved);
        if(relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))throw Error('Bundle link escapes app: '+path.relative(root,file));
        links.push({file:path.relative(root,file),target});
      }else if(item.isDirectory())visit(file);
    }
  }
  visit(root);return links;
}
function copyBundle(source,destination){
  if(fs.existsSync(destination))throw Error('Bundle destination already exists');
  const expected=verifyBundleLinks(source);
  fs.cpSync(source,destination,{recursive:true,verbatimSymlinks:true});
  const actual=verifyBundleLinks(destination);
  if(JSON.stringify(actual)!==JSON.stringify(expected))throw Error('Bundle links changed during copy');
}
module.exports={copyBundle,verifyBundleLinks};
