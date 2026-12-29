import registry from './dist/client/game/models.json';
import {handle} from './room.mjs';
import {routeSocket} from './realtime.mjs';
export {ArenaRoom} from './worker.mjs';

const site=handle(registry);
export default {
  fetch(request,env){
    if(new URL(request.url).pathname==='/api/online/ws')return routeSocket(request,env);
    return site.fetch(request,env);
  }
};
