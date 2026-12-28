import {useRef,type ReactNode} from 'react';

// A file chooser that is a real button, so it can be reached and pressed from the keyboard.
export function FilePick({accept,multiple,className,label,onFiles,children}:{accept:string;multiple?:boolean;className?:string;label?:string;onFiles:(files:File[])=>void;children:ReactNode}){
  const input=useRef<HTMLInputElement>(null);
  return <><button type="button" className={className} aria-label={label} onClick={()=>input.current?.click()}>{children}</button>
    <input ref={input} type="file" accept={accept} multiple={multiple} hidden onChange={e=>{const files=[...(e.target.files||[])];e.target.value='';if(files.length)onFiles(files);}}/></>;
}
