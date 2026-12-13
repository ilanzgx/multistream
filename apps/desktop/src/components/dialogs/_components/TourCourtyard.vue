<script setup lang="ts">
import { useId } from "vue";
defineProps<{ harbor: boolean }>();
const id = useId();
</script>

<template>
  <svg
    aria-hidden="true"
    viewBox="0 0 480 220"
    preserveAspectRatio="xMidYMid slice"
    class="absolute inset-0 size-full"
  >
    <defs>
      <linearGradient :id="id" x2="0" y2="1">
        <stop stop-color="#4389bc" />
        <stop offset=".54" stop-color="#d9e9e7" />
        <stop offset=".55" stop-color="#e8cfad" />
        <stop offset="1" stop-color="#a57a5e" />
      </linearGradient>
      <g :id="id + '-box'">
        <path fill="#4b3d34" d="M0 0h54v49H0z" />
        <path fill="#a57748" d="M4 4h46v41H4z" />
        <path stroke="#735137" stroke-width="2" d="M15 4v41M27 4v41M39 4v41" />
        <path stroke="#d2a46d" stroke-width="5" d="m5 6 44 37M5 43 49 6" />
        <path fill="#634c3b" d="m54 0 20 4v39l-20 6z" />
        <path fill="#ad8c65" d="m57 5 14 2v33l-14 4z" />
        <path stroke="#362e2b" stroke-width="3" d="M9 0v49M45 0v49" />
      </g>
      <g :id="id + '-window'">
        <path fill="#504238" d="M0 0h18v27H0z" />
        <path fill="#2d3943" d="M2 2h14v23H2z" />
        <path stroke="#938373" d="M9 1v24M2 10h14" />
        <path fill="#fce0ae" d="M-2 27h22v3H-2z" />
      </g>
    </defs>
    <rect width="480" height="220" :fill="'url(#' + id + ')'" />
    <path fill="#fff" opacity=".65" d="M122 46h116l-29-5-7-5-34 3-10 4zM263 29h164l-69-6-45 2z" />
    <path
      d="M0 182h480M0 149h480M0 203h480M240 113 32 220M240 113l-58 107m58-107 97 107m-97-107 219 107"
      stroke="#604439"
      opacity=".27"
    />
    <g v-if="!harbor">
      <path fill="#e3bc8a" d="M86 123V63h108v-9h70v21h104v53z" />
      <path fill="#bf875c" d="M200 54h23V30q11-15 23 0v24h12v7h-58z" />
      <path fill="#417a7e" d="M217 31q0-10 17-17 17 7 17 17z" />
      <path
        d="M234 18V9M106 57q124 68 261-22M128 44q130 54 237-1"
        fill="none"
        stroke="#38424a"
        stroke-width="1.6"
      />
      <path fill="#80604a" d="M90 68h104v5H90zM193 54h71v5h-71zM263 74h110v5H263z" />
      <path fill="#ab754f" d="M205 127V96a31 31 0 0 1 62 0v31z" />
      <path fill="#493d39" d="M212 127V97a24 24 0 0 1 48 0v30z" />
      <path fill="#84644c" d="M226 127V99q0-14 12-18-26-1-26 18v28z" />
      <path fill="#efcc97" d="M0 0h104l60 46v104L0 211z" />
      <path fill="#926756" d="M98 0l66 46v104l-66 25z" />
      <path fill="#ae6a45" d="M480 0H367l-60 43v102l173 65z" />
      <path fill="#f0c08b" d="M374 0 307 43v102l67 26z" />
      <path
        fill="none"
        stroke="#8e452d"
        stroke-width="6"
        d="M307 54 375 13h105M307 127l67 18h106"
      />
      <use :href="'#' + id + '-window'" x="324" y="63" />
      <use :href="'#' + id + '-window'" x="133" y="56" />
      <use :href="'#' + id + '-window'" transform="translate(165 80) scale(.8)" />
      <path fill="#413b36" d="M38 0h40v161H38zM386 62h83v77h-83z" />
      <path
        stroke="#a74029"
        stroke-width="5"
        fill="none"
        d="m114 128 10-36 13 31m-18-10 14-2m8-5 16-1-6-6m6 6-6 6"
      />
      <path fill="#503d43" opacity=".47" d="M0 220v-47l170-27 122 74zM480 220l-199-76 199 46z" />
      <use :href="'#' + id + '-box'" transform="translate(262 100) scale(.7)" />
      <use :href="'#' + id + '-box'" transform="translate(78 124) scale(1.45)" />
      <use :href="'#' + id + '-box'" transform="translate(409 118) scale(-1.45 1.45)" />
    </g>
    <g v-else>
      <path fill="#76828a" d="M0 120h480v100H0z" />
      <path fill="#464f63" d="M0 220v-95l348 95zM480 219 277 137l203 22z" />
      <path fill="none" stroke="#efc573" stroke-width="4" d="m93 220 140-102m113 102-83-102" />
      <path fill="#526171" d="M117 116V64l73-23 62 23v55z" />
      <path fill="#afbfc0" d="M131 69h114v49H131z" />
      <path fill="#293344" d="M146 79h73v39h-73z" />
      <path
        stroke="#dc813b"
        stroke-width="5"
        fill="none"
        d="M284 110V25h15v85M205 34h142v-8H205zm9-9 70-18 50 18"
      />
      <path stroke="#444350" d="M253 35v34m-6-34v34" />
      <path fill="#835040" d="M235 67h32v15h-32z" />
      <g
        v-for="(color, i) in ['#2e607a', '#ab513c', '#b88741', '#376568']"
        :key="color"
        :transform="
          ['translate(48 28)', 'translate(48 99)', 'translate(302 45)', 'translate(302 116)'][i]
        "
      >
        <path :fill="color" d="M0 0h130v70H0z" />
        <path
          v-for="x in 11"
          :key="x"
          :d="`M${x * 11} 5v60`"
          stroke="#141e31"
          stroke-width="5"
          opacity=".35"
        />
        <path stroke="#152634" stroke-width="4" fill="none" d="M0 1h130v68H0z" />
        <path fill="#fff" opacity=".67" d="M12 10h23v6H12zM12 18h13v2H12z" />
      </g>
      <use :href="'#' + id + '-box'" transform="translate(263 98) scale(.76)" />
      <use :href="'#' + id + '-box'" transform="translate(114 132) scale(1.15)" />
    </g>
    <path d="M234 110h4m4 0h4m-6-6v4m0 4v4" stroke="#adff7a" stroke-width="1.6" />
  </svg>
</template>
