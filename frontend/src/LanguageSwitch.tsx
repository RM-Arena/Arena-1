import {Languages} from 'lucide-react';
import {setLanguage,useLanguage} from './i18n/locale';
import './language.css';

export function LanguageSwitch(){
  const en=useLanguage()==='en';
  const label=en?'切换为中文':'Switch to English';
  return <button type="button" className="language-switch" translate="no" title={label}
    lang={en?'zh-CN':'en'} aria-label={label} onClick={()=>setLanguage(en?'zh':'en')}>
    <Languages size={16} aria-hidden="true"/>{en?'中文':'EN'}
  </button>;
}
