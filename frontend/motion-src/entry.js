/* Bundle entry — built to ../assets/motion-lib.js (see README.md in this folder).
   Pinned versions live in ~/workspace/tools/motion-14-repos-2026-12-17/
   animejs 5.1.0 · motion 15.0.3 (mini entry only; Motion+ paid tier never used) · ola 1.2.2
   All MIT. Konva deliberately not bundled: the only canvas surface is the simple
   stability line chart, and Konva would add ~150 KB for no visible gain. */
import { animate as animeAnimate, stagger } from 'animejs';
import { animate as motionAnimate } from 'motion/mini';
import Ola from 'ola';

window.NMMotionLib = { animeAnimate, stagger, motionAnimate, Ola };
