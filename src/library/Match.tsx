export function Match({text,query}:{text:string;query:string}){
  const i=query?text.toLowerCase().indexOf(query.toLowerCase()):-1;
  return i<0?<>{text}</>:<>{text.slice(0,i)}<mark>{text.slice(i,i+query.length)}</mark>{text.slice(i+query.length)}</>;
}
