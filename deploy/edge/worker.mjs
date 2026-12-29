// The separate realtime deployment only needs the public game manifest.
// No browser assets, strategies, desktop services or D1 credentials ship here.
import registry from './dist/client/game/models.json';
import {createArenaRoom,routeSocket} from './realtime.mjs';

export const ArenaRoom=createArenaRoom(registry);
export default {
  fetch(request,env){
    const path=new URL(request.url).pathname;
    if(path==='/api/online/ws')return routeSocket(request,env);
    if(path==='/api/health')return Response.json({
      build:registry.build,online:Boolean(env.ROOMS),transport:'websocket',
      realtime:'/api/online/ws',simulation_hz:20,storage:'durable-object-sqlite',
    },{headers:{'Cache-Control':'no-store'}});
    return new Response('Not found',{status:404});
  }
};
