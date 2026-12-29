import {mountOnline} from '../../frontend/src/mountOnline';
import {RoomLink} from './transport.mjs';

mountOnline(()=>new RoomLink());
