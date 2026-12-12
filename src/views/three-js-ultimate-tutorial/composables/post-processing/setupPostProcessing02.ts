import * as THREE from 'three/webgpu'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { bloom } from 'three/addons/tsl/display/BloomNode.js'
import { rgbShift } from 'three/addons/tsl/display/RGBShiftNode.js'
import { dotScreen } from 'three/addons/tsl/display/DotScreenNode.js'
import { fxaa } from 'three/addons/tsl/display/FXAANode.js'
import type { ShallowRef } from 'vue'
import { Pane } from 'tweakpane'
import { pass, renderOutput, uniform, float, vec3 } from 'three/tsl'

type BeforeRenderHandle = (fn: () => void) => () => void
type ResizeHandle = (fn: (width: number, height: number) => void) => () => void

export interface PostProcessingOptions {
  scene: ShallowRef<THREE.Scene | null>
  camera: ShallowRef<THREE.Camera | null>
  renderer: ShallowRef<THREE.WebGPURenderer | null>
  controls: ShallowRef<OrbitControls | null>
  onBeforeRender: BeforeRenderHandle
  onResize?: ResizeHandle
  setFrameRender?: (fn: (() => void) | null) => void
  registerObject?
  unregisterObject?
  setPickingBlocked?
}

const DRACO_DECODER_PATH = '/draco/gltf/'
/** Journey 常用路径；本地没有时会回退到 torusKnot */
const HELMET_MODEL_URL = 'model/others/DamagedHelmet/glTF/DamagedHelmet.gltf'

/**
 * Journey Post-processing（WebGPU）：RenderPipeline 替代 EffectComposer
 * - setFrameRender 接管最终绘制（避免再被 renderer.render 盖掉）
 * - resize：RenderPipeline 跟随 renderer.setSize；onResize 可扩展
 */
export async function setupPostProcessing(
  options: PostProcessingOptions,
): Promise<{ dispose: () => void } | null> {
  const { scene, camera, renderer, setFrameRender, onResize } = options
  if (!scene.value || !camera.value || !renderer.value) {
    console.error('[setupPostProcessing01] scene/camera/renderer is not ready')
    return null
  }

  const root = new THREE.Group()
  root.name = 'post-processing'
  scene.value.add(root)

  let dracoLoader: DRACOLoader | null = null
  let modelScene: THREE.Group | THREE.Object3D | null = null
  let demoMesh: THREE.Mesh | null = null
  let renderPipeline: InstanceType<typeof THREE.RenderPipeline> | null = null
  let bloomPass: ReturnType<typeof bloom> | null = null

  const createGltfLoader = (): GLTFLoader => {
    dracoLoader ??= new DRACOLoader()
    dracoLoader.setDecoderPath(DRACO_DECODER_PATH)
    const loader = new GLTFLoader()
    loader.setDRACOLoader(dracoLoader)
    return loader
  }

  /** 没有头盔模型时仍能看 bloom / tint */
  const createDemoMesh = (): void => {
    const material = new THREE.MeshStandardMaterial({
      color: '#ff8844',
      metalness: 0.8,
      roughness: 0.2,
      emissive: '#331100',
      emissiveIntensity: 0.4,
    })
    demoMesh = new THREE.Mesh(new THREE.TorusKnotGeometry(1, 0.35, 128, 32), material)
    demoMesh.castShadow = true
    demoMesh.receiveShadow = true
    demoMesh.position.set(1, 2, 0)
    root.add(demoMesh)
  }

  const loadModel = async (): Promise<boolean> => {
    try {
      const loader = createGltfLoader()
      const gltf = await loader.loadAsync(HELMET_MODEL_URL)
      gltf.scene.name = 'DamagedHelmet'
      gltf.scene.scale.set(2, 2, 2)
      gltf.scene.rotation.y = Math.PI * 0.5
      gltf.scene.position.set(1, 2, 0)
      gltf.scene.traverse((child) => {
        if (!(child instanceof THREE.Mesh)) return
        child.castShadow = true
        child.receiveShadow = true
        const materials = Array.isArray(child.material) ? child.material : [child.material]
        materials.forEach((material) => {
          if (material && 'envMapIntensity' in material) {
            ;(material as THREE.MeshStandardMaterial).envMapIntensity = 2.5
          }
        })
      })
      modelScene = gltf.scene
      root.add(modelScene)
      return true
    } catch (error) {
      console.warn('[setupPostProcessing01] DamagedHelmet missing, using torusKnot', error)
      return false
    }
  }

  const postParams = {
    bloomEnabled: true,
    rgbShiftEnabled: false,
    dotScreenEnabled: false,
    tintEnabled: false,
    uTint: { x: 0, y: 0, z: 0 },
  }

  const uTint = uniform(vec3(0, 0, 0))
  const uBloomMix = uniform(float(1))
  const uRgbShiftMix = uniform(float(0))
  const uDotScreenMix = uniform(float(0))

  const createPipeline = (): void => {
    if (!scene.value || !camera.value || !renderer.value) return

    renderPipeline = new THREE.RenderPipeline(renderer.value)
    renderPipeline.outputColorTransform = false

    const scenePass = pass(scene.value, camera.value)
    let outputNode = scenePass.getTextureNode('output')

    // Bloom ≈ UnrealBloomPass
    bloomPass = bloom(outputNode)
    bloomPass.threshold.value = 0.6
    bloomPass.strength.value = 0.3
    bloomPass.radius.value = 1
    outputNode = outputNode.add(bloomPass.mul(uBloomMix))

    // RGB Shift（mix 开关，避免每次重建管线）
    const rgbShiftPass = rgbShift(outputNode, 0.005, 0)
    outputNode = outputNode.mul(float(1).sub(uRgbShiftMix)).add(rgbShiftPass.mul(uRgbShiftMix))

    // Dot Screen
    const dotScreenPass = dotScreen(outputNode)
    outputNode = outputNode.mul(float(1).sub(uDotScreenMix)).add(dotScreenPass.mul(uDotScreenMix))

    // Tint ≈ TintShader：color.rgb += uTint
    outputNode = outputNode.add(uTint)

    // Tone + FXAA（替代 GammaCorrectionPass / SMAA）
    outputNode = renderOutput(outputNode)
    outputNode = fxaa(outputNode)

    renderPipeline.outputNode = outputNode

    setFrameRender?.(() => {
      renderPipeline?.render()
    })
  }

  const loaded = await loadModel()
  if (!loaded) createDemoMesh()

  createPipeline()

  const syncEffectMix = (): void => {
    uBloomMix.value = postParams.bloomEnabled ? 1 : 0
    uRgbShiftMix.value = postParams.rgbShiftEnabled ? 1 : 0
    uDotScreenMix.value = postParams.dotScreenEnabled ? 1 : 0
    const tintScale = postParams.tintEnabled ? 1 : 0
    uTint.value.set(
      postParams.uTint.x * tintScale,
      postParams.uTint.y * tintScale,
      postParams.uTint.z * tintScale,
    )
  }
  syncEffectMix()

  // RenderPipeline 跟随 renderer.setSize；登记 onResize 方便以后加自定义 RT
  const unsubscribeResize = onResize?.((_width, _height) => {
    // no-op
  })

  let paneContainer: HTMLDivElement | null = null
  let postPane: Pane | null = null
  const createPane = () => {
    paneContainer = document.createElement('div')
    Object.assign(paneContainer.style, {
      position: 'fixed',
      top: '100px',
      right: '8px',
      zIndex: '20',
    })
    document.body.appendChild(paneContainer)

    postPane = new Pane({ title: 'Post Processing', container: paneContainer })
    const folder = postPane.addFolder({ title: 'Effects' })
    folder.addBinding(postParams, 'bloomEnabled', { label: 'bloom' }).on('change', syncEffectMix)
    folder
      .addBinding(postParams, 'rgbShiftEnabled', { label: 'rgbShift' })
      .on('change', syncEffectMix)
    folder
      .addBinding(postParams, 'dotScreenEnabled', { label: 'dotScreen' })
      .on('change', syncEffectMix)
    folder.addBinding(postParams, 'tintEnabled', { label: 'tint' }).on('change', syncEffectMix)

    const tintFolder = postPane.addFolder({ title: 'Tint' })
    tintFolder
      .addBinding(postParams.uTint, 'x', { min: -1, max: 1, step: 0.001, label: 'red' })
      .on('change', syncEffectMix)
    tintFolder
      .addBinding(postParams.uTint, 'y', { min: -1, max: 1, step: 0.001, label: 'green' })
      .on('change', syncEffectMix)
    tintFolder
      .addBinding(postParams.uTint, 'z', { min: -1, max: 1, step: 0.001, label: 'blue' })
      .on('change', syncEffectMix)

    if (bloomPass) {
      const bloomFolder = postPane.addFolder({ title: 'Bloom' })
      bloomFolder.addBinding(bloomPass.threshold, 'value', {
        min: 0,
        max: 1,
        step: 0.001,
        label: 'threshold',
      })
      bloomFolder.addBinding(bloomPass.strength, 'value', {
        min: 0,
        max: 2,
        step: 0.001,
        label: 'strength',
      })
      bloomFolder.addBinding(bloomPass.radius, 'value', {
        min: 0,
        max: 2,
        step: 0.001,
        label: 'radius',
      })
    }
  }
  createPane()

  const disposeObject3D = (object: THREE.Object3D): void => {
    object.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return
      child.geometry?.dispose()
      const materials = Array.isArray(child.material) ? child.material : [child.material]
      materials.forEach((material) => {
        if (!material) return
        Object.values(material).forEach((value) => {
          if (value instanceof THREE.Texture) value.dispose()
        })
        material.dispose()
      })
    })
  }

  const dispose = (): void => {
    unsubscribeResize?.()
    setFrameRender?.(null)
    renderPipeline = null
    bloomPass = null

    if (modelScene) {
      modelScene.removeFromParent()
      disposeObject3D(modelScene)
      modelScene = null
    }

    if (demoMesh) {
      demoMesh.removeFromParent()
      disposeObject3D(demoMesh)
      demoMesh = null
    }

    disposeObject3D(root)
    scene.value?.remove(root)

    dracoLoader?.dispose()
    dracoLoader = null

    postPane?.dispose()
    postPane = null
    paneContainer?.remove()
    paneContainer = null
  }

  return { dispose }
}
