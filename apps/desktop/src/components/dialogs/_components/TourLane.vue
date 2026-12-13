<script setup lang="ts">
import { useId } from "vue";
const id = useId();
const teams = ["#55dfff", "#ff596a"];
const groves = [
  [-211, 45],
  [-150, 76],
  [-81, 41],
  [-22, 9],
  [-232, 145],
  [-156, 207],
  [-106, 156],
  [-35, 181],
  [538, 58],
  [611, 18],
  [674, 83],
  [742, 38],
  [520, 190],
  [594, 140],
  [640, 205],
  [719, 165],
  [12, 95],
  [70, 16],
  [120, 78],
  [191, 19],
  [245, 0],
  [457, 138],
  [373, 185],
  [302, 217],
  [100, 47],
  [406, 221],
];
</script>
<template>
  <svg
    aria-hidden="true"
    viewBox="-235 0 990 220"
    preserveAspectRatio="xMidYMid slice"
    class="absolute inset-0 size-full"
  >
    <defs>
      <linearGradient :id="id" x2=".35" y2="1">
        <stop stop-color="#143a3d" />
        <stop offset=".5" stop-color="#689656" />
        <stop offset="1" stop-color="#143c40" />
      </linearGradient>
      <g :id="id + '-tree'">
        <ellipse cy="6" rx="23" ry="12" fill="#102e37" />
        <path fill="#104439" d="M-23 0 0-42 23 0 0 9Z" />
        <path fill="#226148" d="M-19-13 0-47 19-13 0-5Z" />
        <path fill="#348065" d="M-12-26 0-54 13-26 0-20Z" />
        <path fill="#8fba66" d="M-10-29 0-54 2-37Z" />
      </g>
      <g :id="id + '-tower'">
        <ellipse rx="29" ry="16" fill="#172b34" stroke="#bdab77" stroke-width="3" />
        <ellipse cy="-5" rx="23" ry="13" fill="#79817a" />
        <path fill="#4b5262" stroke="#262e3e" stroke-width="2" d="m-14-6 5-32h18l6 32-15 8Z" />
        <path fill="#b1af94" d="m-14-6 5-32h9V1z" />
        <path
          fill="#d8bf79"
          d="m-11-16 11 4 12-4v5L0-7l-11-4zM-19-48l19 15 19-15-6 21-13 5-13-5z"
        />
        <circle cy="-48" r="23" fill="currentColor" opacity=".21" />
        <path fill="currentColor" stroke="#ffefbd" stroke-width="1.6" d="M0-66 9-49 0-36-9-49Z" />
        <path fill="#fff" opacity=".65" d="M0-64v18l-7-3Z" />
        <path stroke="#192536" stroke-width="6" d="M-21-73h42" />
        <path stroke="currentColor" stroke-width="3" d="M-20-73h34" />
      </g>
      <g :id="id + '-unit'">
        <ellipse cy="3" rx="9" ry="5" fill="#212e3e" opacity=".75" />
        <path fill="currentColor" stroke="#29354b" stroke-width="2" d="M-7 1 0-12 7 1 0 5Z" />
        <circle cy="-7" r="5" fill="#29354b" stroke="currentColor" stroke-width="2" />
        <path stroke="#ffe599" stroke-width="2" d="M-2-6h4" />
      </g>
    </defs>
    <rect x="-235" width="990" height="220" :fill="'url(#' + id + ')'" />
    <path d="M129-40Q222 33 257 126L395 272" fill="none" stroke="#245353" stroke-width="65" />
    <path d="M129-40Q222 33 257 126L395 272" fill="none" stroke="#37848b" stroke-width="44" />
    <path d="M-70 281 590-59" stroke="#506840" stroke-width="119" />
    <path d="M-70 281 590-59" stroke="#8b905c" stroke-width="91" />
    <g transform="translate(260 110) rotate(-27)">
      <path
        v-for="n in 19"
        :key="n"
        :transform="`translate(${(n - 10) * 29} 0)`"
        d="M-14-28 -5-35 12-33 14-8 7-3-14-7ZM-13-4 11-1 9 18-9 24-14 13ZM-8 26 13 20 11 33-10 36Z"
        :fill="n % 3 === 0 ? '#bcad7c' : '#aca477'"
      />
      <path
        d="M-205 0h410"
        stroke="#f0de93"
        opacity=".42"
        stroke-width="2"
        stroke-dasharray="24 7"
      />
      <circle r="39" fill="#778878" stroke="#d2c99b" stroke-width="4" />
      <path fill="#c8c492" d="M0-36 9-9 34 0 9 9 0 36-9 9-34 0-9-9Z" />
    </g>
    <g v-for="([x, y], index) in groves" :key="index" :transform="`translate(${x} ${y})`">
      <path fill="#213949" d="M-52 8-32-26 15-34 51 5 19 25-33 20Z" />
      <path fill="#49605b" d="M-50 7-23-8 28-12 51 5 18 12Z" />
      <use :href="'#' + id + '-tree'" transform="translate(-24 5) scale(.83)" />
      <use :href="'#' + id + '-tree'" transform="translate(17 8) scale(1.13)" />
      <use :href="'#' + id + '-tree'" transform="translate(-5 21) scale(.73)" />
    </g>
    <g v-for="(color, i) in teams" :key="color" :style="{ color }">
      <use
        :href="'#' + id + '-tower'"
        :transform="i ? 'translate(356 84) scale(.79)' : 'translate(160 181)'"
      />
      <g :transform="i ? 'translate(280 101)' : 'translate(240 124)'">
        <use
          v-for="(pos, j) in [
            [0, 0],
            [18, -12],
            [24, 6],
            [40, -9],
          ]"
          :key="j"
          :href="'#' + id + '-unit'"
          :transform="`translate(${(i ? 1 : -1) * (pos[0] ?? 0)} ${(i ? 1 : -1) * (pos[1] ?? 0)})`"
        />
      </g>
      <g :transform="i ? 'translate(290 142)' : 'translate(218 94)'">
        <circle r="19" fill="currentColor" opacity=".3" />
        <ellipse rx="17" ry="9" fill="#1c2544" stroke="currentColor" stroke-width="2" />
        <path
          fill="currentColor"
          stroke="#21243c"
          stroke-width="2"
          d="M-16 3-8-13-14-23 0-19 15-23 9-12 16 3 1 9Z"
        />
        <path fill="#283455" stroke="#ffe295" stroke-width="2" d="M-8-14 0-27 9-14 0-5Z" />
        <path stroke="#131b2a" stroke-width="8" d="M-20-34h40" />
        <path stroke="currentColor" stroke-width="4" d="M-19-34h32" />
      </g>
    </g>
    <circle cx="261" cy="109" r="10" fill="#fff3ab" opacity=".5" />
    <path fill="#ffffda" d="m260 91 3 14 12 3-11 3-3 15-3-14-13-3 12-4z" />
  </svg>
</template>
