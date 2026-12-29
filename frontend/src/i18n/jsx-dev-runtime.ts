import {jsxDEV as render} from 'react/jsx-dev-runtime';
import {displayProps} from './presentation';
export {Fragment} from 'react/jsx-dev-runtime';
export const jsxDEV:typeof render=(type,props,key,items,source,self)=>
  render(type,displayProps(type,props),key,items,source,self);
