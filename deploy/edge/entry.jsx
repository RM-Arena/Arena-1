import React from 'react';
import {createRoot} from 'react-dom/client';
import {OnlineArena} from '../../frontend/src/OnlineArena';
import '../../frontend/src/style.css';
import {RoomLink} from './transport.mjs';

const openConnection=()=>new RoomLink();
createRoot(document.getElementById('root')).render(<OnlineArena openConnection={openConnection}/>);
