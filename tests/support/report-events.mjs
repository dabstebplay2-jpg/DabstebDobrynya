export default async function* events(source) {
  for await(const {type,data} of source) {
    if(type==='test:summary'&&!data.file){
      yield JSON.stringify({type,counts:data.counts,success:data.success})+'\n';
    }else if(type==='test:pass'||type==='test:fail'){
      const {name,file,line,skip,todo,details}=data;
      yield JSON.stringify({type,name,file,line,skip,todo,kind:details.type,ms:details.duration_ms,
        failure:details.error?.failureType})+'\n';
    }
  }
}
