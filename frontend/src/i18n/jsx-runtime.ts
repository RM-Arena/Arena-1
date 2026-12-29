import {jsx as render,jsxs as renderMany} from 'react/jsx-runtime';
import {displayProps} from './presentation';
export {Fragment} from 'react/jsx-runtime';
export const jsx:typeof render=(type,props,key)=>render(type,displayProps(type,props),key);
export const jsxs:typeof renderMany=(type,props,key)=>renderMany(type,displayProps(type,props),key);
