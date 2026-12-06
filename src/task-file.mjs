import {randomUUID} from 'node:crypto';
import {open,readFile,rename,unlink} from 'node:fs/promises';
import {dirname} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

async function replace(staged,path) {
  // Stage 09.1. Retry only replacement of the same prepared file.
  for(const wait of [20,40,80,160,0]){
    try {await rename(staged,path);return;}
    catch(error){
      if(!wait||process.platform!=='win32'||!['EBUSY','EACCES','EPERM'].includes(error.code))throw error;
      await delay(wait);
    }
  }
}

export async function syncTaskParent(path) {
  // Node's Windows file API cannot open directories for fsync.
  if(process.platform==='win32')return;
  let directory;
  try {
    directory=await open(dirname(path),'r');
    await directory.sync();
  } catch(error) {
    if(!['ENOTSUP','EOPNOTSUPP','EINVAL','ENOSYS','EBADF'].includes(error.code))throw error;
  } finally {await directory?.close();}
}

export async function writeTaskFile(path,bytes) {
  const staged=path+'.'+randomUUID()+'.tmp';
  let file,created=false,replacing=false,visible=false;
  try {
    file=await open(staged,'wx',0o600);
    created=true;
    await file.writeFile(bytes);
    await file.sync();
    await file.close();
    file=undefined;
    replacing=true;
    await replace(staged,path);
    visible=true;
    await syncTaskParent(path);
  } catch(error) {
    await file?.close().catch(()=>{});
    if(replacing&&!visible){
      try {visible=(await readFile(path)).equals(bytes);}
      catch(checkError){visible=checkError.code!=='ENOENT';}
    }
    if(created)await unlink(staged).catch(()=>{});
    if(visible)throw Object.assign(Error('Результат замены файла требует проверки.',{cause:error}),
      {code:'TASK_COMMIT_UNCERTAIN',status:503});
    throw error;
  }
}
