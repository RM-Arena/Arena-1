import type {Theme} from 'vitepress';
import DefaultTheme from 'vitepress/theme-without-fonts';
import Layout from './Layout.vue';
import ArenaHome from './ArenaHome.vue';
import ControlBoard from './ControlBoard.vue';
import ReviveBar from './ReviveBar.vue';
import Robots from './Robots.vue';
import './style.css';

export default {
  extends:DefaultTheme,Layout,
  enhanceApp({app}){app.component('ArenaHome',ArenaHome);app.component('ControlBoard',ControlBoard);app.component('ReviveBar',ReviveBar);app.component('Robots',Robots);},
} satisfies Theme;
