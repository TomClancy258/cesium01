<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue'
import { useThreeScene } from './composables/useThreeScene'
import { setupGalaxy } from '@/views/three-js-ultimate-tutorial/composables/setupGalaxy.ts'
// import { setupPhysics01 } from '@/views/three-js-ultimate-tutorial/composables/setupPhysics01.ts'
// import { setupPhysics02 } from '@/views/three-js-ultimate-tutorial/composables/setupPhysics02.ts'
import { setupEnvironmentMap } from '@/views/three-js-ultimate-tutorial/composables/setupEnvironmentMap.ts'
import { setupRealisticRender } from '@/views/three-js-ultimate-tutorial/composables/setupRealisticRender.ts'
import { setupShader } from '@/views/three-js-ultimate-tutorial/composables/shader/setupShader.ts'
import { setupRagingSea } from '@/views/three-js-ultimate-tutorial/composables/setupRagingSea.ts'
import { setupAnimatedGalaxy } from '@/views/three-js-ultimate-tutorial/composables/setupAnimatedGalaxy.ts'
import { setupCoffeeSmoke } from '@/views/three-js-ultimate-tutorial/composables/setupCoffeeSmoke.ts'
import { setupHologram } from '@/views/three-js-ultimate-tutorial/composables/setupHologram.ts'
import { setupFireworks } from '@/views/three-js-ultimate-tutorial/composables/setupFireworks.ts'
import { setupLightsShading } from '@/views/three-js-ultimate-tutorial/composables/setupLightsShading.ts'
import { setupRagingSeaShading } from '@/views/three-js-ultimate-tutorial/composables/setupRagingSeaShading.ts'
import { setupHalftoneShading } from '@/views/three-js-ultimate-tutorial/composables/setupHalftoneShading.ts'
import { setupEarth } from '@/views/three-js-ultimate-tutorial/composables/setupEarth.ts'
import { setupParticlesCursorAnimation } from '@/views/three-js-ultimate-tutorial/composables/setupParticlesCursorAnimation.ts'
import { setupParticlesMorphing } from '@/views/three-js-ultimate-tutorial/composables/setupParticlesMorphing.ts'
import {
  setupGpgpuFlowFieldParticlesPhaseOne,
} from '@/views/three-js-ultimate-tutorial/composables/gpgpu-flow-field-particles/setupGpgpuFlowFieldParticlesPhaseOne.ts'
import {
  setupGpgpuFlowFieldParticlesPhaseTwo,
} from '@/views/three-js-ultimate-tutorial/composables/gpgpu-flow-field-particles/setupGpgpuFlowFieldParticlesPhaseTwo.ts'
import {
  setupGpgpuFlowFieldParticlesPhaseThree,
} from '@/views/three-js-ultimate-tutorial/composables/gpgpu-flow-field-particles/setupGpgpuFlowFieldParticlesPhaseThree.ts'
import {
  setupGpgpuFlowFieldParticlesPhaseOneTwo,
} from '@/views/three-js-ultimate-tutorial/composables/gpgpu-flow-field-particles/test/setupGpgpuFlowFieldParticlesPhaseOneTwo.ts'
import {
  setupGpgpuFlowFieldParticlesPhaseEnd,
} from '@/views/three-js-ultimate-tutorial/composables/gpgpu-flow-field-particles/test/setupGpgpuFlowFieldParticlesPhaseEnd.ts'
import {
  setupWobblySphere,
} from '@/views/three-js-ultimate-tutorial/composables/setupWobblySphere.ts'
import {
  setupSlicedModel,
} from '@/views/three-js-ultimate-tutorial/composables/setupSlicedModel.ts'
import {
  setupProceduralTerrain,
} from '@/views/three-js-ultimate-tutorial/composables/setupProceduralTerrain.ts'
import {
  setupPostProcessing01,
} from '@/views/three-js-ultimate-tutorial/composables/post-processing/setupPostProcessing01.ts'
import {
  setupImportingAndOptimizingTheScene,
} from '@/views/three-js-ultimate-tutorial/composables/setupImportingAndOptimizingTheScene.ts'

import {
  useScenePicking,
  type ScenePickHit,
} from '@/views/webgpu-tsl/composables/useScenePicking.ts'

const {
  containerRef,
  scene,
  camera,
  renderer,
  controls,
  setFrameRender,
  initScene,
  onBeforeRender,
  onResize,
} = useThreeScene()

let addImpact: ((hit: ScenePickHit) => void) | undefined
let updateSphereParticles: ((hit: ScenePickHit) => void) | undefined
let addFireworks: ((hit: ScenePickHit) => void) | undefined
let offsetParticles: ((hit: ScenePickHit) => void) | undefined

const {
  registerObject,
  unregisterObject,
  setBlocked,
  bindPicking,
  unbindPicking,
} = useScenePicking({
  camera,
  renderer,
  onHover: (hit) => {
    // console.log('[WebGPU] hover', hit?.object.name ?? null, hit?.point ?? null)
    // updateSphereParticles(hit)
    // 雪地球体跟随在 setupSnow 内用数学平面求交，不走网格拾取
    // offsetParticles(hit)
  },
  onSelect: (hit) => {
    // addImpact?.(hit)
    // addFireworks(hit)
  },
})

let disposePhysics: (() => void) | undefined
let disposeGalaxy: (() => void) | undefined
let disposeEnvironmentMap: (() => void) | undefined
let disposeRealisticRender: (() => void) | undefined
let disposeShader: (() => void) | undefined
let disposeRagingSea: (() => void) | undefined
let disposeAnimatedGalaxy: (() => void) | undefined
let disposeCoffeeSmoke: (() => void) | undefined
let disposeHologram: (() => void) | undefined
let disposeFireworks: (() => void) | undefined
let disposeLightsShading: (() => void) | undefined
let disposeRagingSeaShading: (() => void) | undefined
let disposeHalftoneShading: (() => void) | undefined
let disposeEarth: (() => void) | undefined
let disposeParticlesCursorAnimation: (() => void) | undefined
let disposeParticlesMorphing: (() => void) | undefined
let disposeGpgpuFlowFieldParticles: (() => void) | undefined
let disposeWobblySphere: (() => void) | undefined
let disposeSlicedModel: (() => void) | undefined
let disposeProceduralTerrain: (() => void) | undefined
let disposePostProcessing: (() => void) | undefined
let disposeImportingAndOptimizingTheScene: (() => void) | undefined

onMounted(async () => {
  await initScene()

  // const galaxyApi = (await setupGalaxy({
  //   scene,
  //   camera,
  //   renderer,
  //   controls,
  //   setFrameRender,
  //   registerObject,
  //   unregisterObject,
  //   setPickingBlocked: setBlocked,
  //   onBeforeRender,
  // })) as {
  //   dispose: () => void
  //   updatePetal: (hit: ScenePickHit) => void
  // } | null
  // disposeGalaxy = galaxyApi?.dispose

  // const physicsApi = await setupPhysics01({
  //   scene,
  //   camera,
  //   renderer,
  //   controls,
  //   setFrameRender,
  //   setPickingBlocked: setBlocked,
  //   onBeforeRender,
  //
  //   registerObject
  // })
  // disposePhysics = physicsApi?.dispose

  // const environmentMapApi = (await setupEnvironmentMap({
  //   scene,
  //   camera,
  //   renderer,
  //   controls,
  //   setFrameRender,
  //   registerObject,
  //   unregisterObject,
  //   setPickingBlocked: setBlocked,
  //   onBeforeRender,
  // })) as {
  //   dispose: () => void
  //   updatePetal: (hit: ScenePickHit) => void
  // } | null
  // disposeEnvironmentMap = environmentMapApi?.dispose

  // const realisticRenderApi = (await setupRealisticRender({
  //   scene,
  //   camera,
  //   renderer,
  //   controls,
  //   setFrameRender,
  //   registerObject,
  //   unregisterObject,
  //   setPickingBlocked: setBlocked,
  //   onBeforeRender,
  // })) as {
  //   dispose: () => void
  //   updatePetal: (hit: ScenePickHit) => void
  // } | null
  // disposeRealisticRender = realisticRenderApi?.dispose

  // const shaderApi = (await setupShader({
  //   scene,
  //   camera,
  //   renderer,
  //   controls,
  //   setFrameRender,
  //   registerObject,
  //   unregisterObject,
  //   setPickingBlocked: setBlocked,
  //   onBeforeRender,
  // })) as {
  //   dispose: () => void
  //   updatePetal: (hit: ScenePickHit) => void
  // } | null
  // disposeShader = shaderApi?.dispose

  // const ragingSeaApi = (await setupRagingSea({
  //   scene,
  //   camera,
  //   renderer,
  //   controls,
  //   setFrameRender,
  //   registerObject,
  //   unregisterObject,
  //   setPickingBlocked: setBlocked,
  //   onBeforeRender,
  // })) as {
  //   dispose: () => void
  //   updatePetal: (hit: ScenePickHit) => void
  // } | null
  // disposeRagingSea = ragingSeaApi?.dispose

  // const animatedGalaxyApi = (await setupAnimatedGalaxy({
  //   scene,
  //   camera,
  //   renderer,
  //   controls,
  //   setFrameRender,
  //   registerObject,
  //   unregisterObject,
  //   setPickingBlocked: setBlocked,
  //   onBeforeRender,
  // })) as {
  //   dispose: () => void
  //   updatePetal: (hit: ScenePickHit) => void
  // } | null
  // disposeAnimatedGalaxy = animatedGalaxyApi?.dispose

  // const coffeeSmokeApi = (await setupCoffeeSmoke({
  //   scene,
  //   camera,
  //   renderer,
  //   controls,
  //   setFrameRender,
  //   registerObject,
  //   unregisterObject,
  //   setPickingBlocked: setBlocked,
  //   onBeforeRender,
  // })) as {
  //   dispose: () => void
  //   updatePetal: (hit: ScenePickHit) => void
  // } | null
  // disposeCoffeeSmoke = coffeeSmokeApi?.dispose

  // const hologramApi = (await setupHologram({
  //   scene,
  //   camera,
  //   renderer,
  //   controls,
  //   setFrameRender,
  //   registerObject,
  //   unregisterObject,
  //   setPickingBlocked: setBlocked,
  //   onBeforeRender,
  // })) as {
  //   dispose: () => void
  //   updatePetal: (hit: ScenePickHit) => void
  // } | null
  // disposeHologram = hologramApi?.dispose

  // const fireworksApi = (await setupFireworks({
  //   scene,
  //   camera,
  //   renderer,
  //   controls,
  //   setFrameRender,
  //   registerObject,
  //   unregisterObject,
  //   setPickingBlocked: setBlocked,
  //   onBeforeRender,
  // })) as {
  //   dispose: () => void
  //   addFireworks: (hit: ScenePickHit) => void
  // } | null
  // disposeFireworks = fireworksApi?.dispose
  // addFireworks = fireworksApi?.addFireworks

  // const lightsShadingApi = (await setupLightsShading({
  //   scene,
  //   camera,
  //   renderer,
  //   controls,
  //   setFrameRender,
  //   registerObject,
  //   unregisterObject,
  //   setPickingBlocked: setBlocked,
  //   onBeforeRender,
  // })) as {
  //   dispose: () => void
  //   addFireworks: (hit: ScenePickHit) => void
  // } | null
  // disposeLightsShading = lightsShadingApi?.dispose

  // const ragingSeaShadingApi = (await setupRagingSeaShading({
  //   scene,
  //   camera,
  //   renderer,
  //   controls,
  //   setFrameRender,
  //   registerObject,
  //   unregisterObject,
  //   setPickingBlocked: setBlocked,
  //   onBeforeRender,
  // })) as {
  //   dispose: () => void
  //   updatePetal: (hit: ScenePickHit) => void
  // } | null
  // disposeRagingSeaShading = ragingSeaShadingApi?.dispose

  // const halftoneShadingApi = (await setupHalftoneShading({
  //   scene,
  //   camera,
  //   renderer,
  //   controls,
  //   setFrameRender,
  //   registerObject,
  //   unregisterObject,
  //   setPickingBlocked: setBlocked,
  //   onBeforeRender,
  // })) as {
  //   dispose: () => void
  //   addFireworks: (hit: ScenePickHit) => void
  // } | null
  // disposeHalftoneShading = halftoneShadingApi?.dispose

  // const earthApi = (await setupEarth({
  //   scene,
  //   camera,
  //   renderer,
  //   controls,
  //   setFrameRender,
  //   registerObject,
  //   unregisterObject,
  //   setPickingBlocked: setBlocked,
  //   onBeforeRender,
  // })) as {
  //   dispose: () => void
  //   addFireworks: (hit: ScenePickHit) => void
  // } | null
  // disposeEarth = earthApi?.dispose

  // const particlesCursorAnimationApi = (await setupParticlesCursorAnimation({
  //   scene,
  //   camera,
  //   renderer,
  //   controls,
  //   setFrameRender,
  //   registerObject,
  //   unregisterObject,
  //   setPickingBlocked: setBlocked,
  //   onBeforeRender,
  // })) as {
  //   dispose: () => void
  //   addFireworks: (hit: ScenePickHit) => void
  // } | null
  // disposeParticlesCursorAnimation = particlesCursorAnimationApi?.dispose
  // offsetParticles = particlesCursorAnimationApi?.offsetParticles

  // const particlesMorphingApi = (await setupParticlesMorphing({
  //   scene,
  //   camera,
  //   renderer,
  //   controls,
  //   setFrameRender,
  //   registerObject,
  //   unregisterObject,
  //   setPickingBlocked: setBlocked,
  //   onBeforeRender,
  // })) as {
  //   dispose: () => void
  //   addFireworks: (hit: ScenePickHit) => void
  // } | null
  // disposeParticlesMorphing = particlesMorphingApi?.dispose

  // const gpgpuFlowFieldParticlesApi = (await setupGpgpuFlowFieldParticlesPhaseOne({
  // const gpgpuFlowFieldParticlesApi = (await setupGpgpuFlowFieldParticlesPhaseTwo({
  // const gpgpuFlowFieldParticlesApi = (await setupGpgpuFlowFieldParticlesPhaseThree({
  // const gpgpuFlowFieldParticlesApi = (await setupGpgpuFlowFieldParticlesPhaseOneTwo({
  // const gpgpuFlowFieldParticlesApi = (await setupGpgpuFlowFieldParticlesPhaseEnd({
  //   scene,
  //   camera,
  //   renderer,
  //   controls,
  //   setFrameRender,
  //   registerObject,
  //   unregisterObject,
  //   setPickingBlocked: setBlocked,
  //   onBeforeRender,
  // })) as {
  //   dispose: () => void
  //   addFireworks: (hit: ScenePickHit) => void
  // } | null
  // disposeGpgpuFlowFieldParticles = gpgpuFlowFieldParticlesApi?.dispose

  // const wobblySphereApi = (await setupWobblySphere({
  //   scene,
  //   camera,
  //   renderer,
  //   controls,
  //   setFrameRender,
  //   registerObject,
  //   unregisterObject,
  //   setPickingBlocked: setBlocked,
  //   onBeforeRender,
  // })) as {
  //   dispose: () => void
  //   addFireworks: (hit: ScenePickHit) => void
  // } | null
  // disposeWobblySphere = wobblySphereApi?.dispose

  // const slicedModelApi = (await setupSlicedModel({
  //   scene,
  //   camera,
  //   renderer,
  //   controls,
  //   setFrameRender,
  //   registerObject,
  //   unregisterObject,
  //   setPickingBlocked: setBlocked,
  //   onBeforeRender,
  // })) as {
  //   dispose: () => void
  //   addFireworks: (hit: ScenePickHit) => void
  // } | null
  // disposeSlicedModel = slicedModelApi?.dispose

  // const proceduralTerrainApi = (await setupProceduralTerrain({
  //   scene,
  //   camera,
  //   renderer,
  //   controls,
  //   setFrameRender,
  //   registerObject,
  //   unregisterObject,
  //   setPickingBlocked: setBlocked,
  //   onBeforeRender,
  // })) as {
  //   dispose: () => void
  //   addFireworks: (hit: ScenePickHit) => void
  // } | null
  // disposeProceduralTerrain = proceduralTerrainApi?.dispose

  // const postProcessingApi = (await setupPostProcessing01({
  //   scene,
  //   camera,
  //   renderer,
  //   controls,
  //   setFrameRender,
  //   onResize,
  //   registerObject,
  //   unregisterObject,
  //   setPickingBlocked: setBlocked,
  //   onBeforeRender,
  // })) as {
  //   dispose: () => void
  // } | null
  // disposePostProcessing = postProcessingApi?.dispose

  const importingAndOptimizingTheSceneApi = (await setupImportingAndOptimizingTheScene({
    scene,
    camera,
    renderer,
    controls,
    setFrameRender,
    onResize,
    registerObject,
    unregisterObject,
    setPickingBlocked: setBlocked,
    onBeforeRender,
  })) as {
    dispose: () => void
  } | null
  disposeImportingAndOptimizingTheScene = importingAndOptimizingTheSceneApi?.dispose

  bindPicking()
})

onUnmounted(() => {
  unbindPicking()
  addImpact = undefined
  offsetParticles = undefined
  disposeGalaxy?.()
  disposeGalaxy = undefined
  disposePhysics?.()
  disposePhysics = undefined
  disposeEnvironmentMap?.()
  disposeEnvironmentMap = undefined
  disposeRealisticRender?.()
  disposeRealisticRender = undefined
  disposeShader?.()
  disposeShader = undefined
  disposeRagingSea?.()
  disposeRagingSea = undefined
  disposeAnimatedGalaxy?.()
  disposeAnimatedGalaxy = undefined
  disposeCoffeeSmoke?.()
  disposeCoffeeSmoke = undefined
  disposeHologram?.()
  disposeHologram = undefined
  disposeFireworks?.()
  disposeFireworks = undefined
  disposeLightsShading?.()
  disposeLightsShading = undefined
  disposeRagingSeaShading?.()
  disposeRagingSeaShading = undefined
  disposeHalftoneShading?.()
  disposeHalftoneShading = undefined
  disposeEarth?.()
  disposeEarth = undefined
  disposeParticlesCursorAnimation?.()
  disposeParticlesCursorAnimation = undefined
  disposeParticlesMorphing?.()
  disposeParticlesMorphing = undefined
  disposeGpgpuFlowFieldParticles?.()
  disposeGpgpuFlowFieldParticles = undefined
  disposeWobblySphere?.()
  disposeWobblySphere = undefined
  disposeSlicedModel?.()
  disposeSlicedModel = undefined
  disposeProceduralTerrain?.()
  disposeProceduralTerrain = undefined
  disposePostProcessing?.()
  disposePostProcessing = undefined
  disposeImportingAndOptimizingTheScene?.()
  disposeImportingAndOptimizingTheScene = undefined
})
</script>

<template>
  <div class="shader-page">
    <div ref="containerRef" class="three-container"></div>
  </div>
</template>

<style scoped lang="scss">
.shader-page {
  position: relative;
  width: 100%;
  height: calc(100vh - 48px);
  overflow: hidden;
}

.three-container {
  position: relative;
  width: 100%;
  height: 100%;
  background: #0b1220;

  > :deep(canvas) {
    display: block;
    width: 100%;
    height: 100%;
  }
}

:deep(.profiler-toggle) {
  top: 65px;
}
:deep(.profiler-mini-panel) {
  top: 110px;
}
</style>
