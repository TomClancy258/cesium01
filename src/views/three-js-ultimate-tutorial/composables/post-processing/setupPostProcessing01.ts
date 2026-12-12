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
import {
  pass, renderOutput, uniform, float, vec3, vec2,
  texture, uv, convertToTexture, Fn, time, normalize, clamp, dot,
} from 'three/tsl'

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
export async function setupPostProcessing01(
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

  let interfaceNormalMap: THREE.Texture | null = null
  const getInterfaceNormalMap=async ()=>{
    interfaceNormalMap = await new THREE.TextureLoader().loadAsync(
      '/textures/floor/interfaceNormalMap.png',
    )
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
      // gltf.scene.rotation.y = Math.PI * 0.5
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

// Effect composer 效果管线
    //类似于const effectComposer = new EffectComposer(renderer, renderTarget)
    renderPipeline = new THREE.RenderPipeline(renderer.value)
    //关掉管线末尾自动做的 tone mapping + 颜色空间转换（默认 true 会在最后偷偷套一层 renderOutput）。
    //默认true，需要转换之后再跑fxaa抗锯齿、某些依赖显示色域的效果，则置为false且renderOutput(outputNode)
    //renderOutput(outputNode)+outputColorTransform = false 必须同时出现，解决颜色暗，且转为srgb
    renderPipeline.outputColorTransform = false

// Render pass
    const scenePass = pass(scene.value, camera.value)
    //把场景scene渲染成一张图，outputNode 是这张图的纹理节点
    let outputNode = scenePass.getTextureNode('output')

    // Bloom ≈ UnrealBloomPass
    bloomPass = bloom(outputNode)
    bloomPass.threshold.value = 0.6
    bloomPass.strength.value = 0.3
    bloomPass.radius.value = 1
    //uBloomMix = 0 时光晕为 0，等于没 bloom；1 就完整加上。
    //在原有场景上加上bloom特效，即：原图 + 光晕 * 开关(0/1)
    outputNode = outputNode.add(bloomPass.mul(uBloomMix))

    // RGB Shift（mix 开关，避免每次重建管线）
    //参数二amount：错位强度（通道分开多少）；参数三angle：错位方向角（弧度），0≈沿+X
    const rgbShiftPass = rgbShift(outputNode, 0.005, 0)
    //outputNode.mul 是整图替换型效果
    outputNode = outputNode
      .mul(float(1).sub(uRgbShiftMix)) //原图 * (1 - t)
      .add(rgbShiftPass.mul(uRgbShiftMix)) // 效果 * t
    // mix=0 → 只要原图；mi=1 → 只要效果
    //当mix=1时，只要效果，outputNode=outputNode.mul(0).add(rgbShiftPass.mul(1))=rgbShiftPass
    //当mix=0时，只要原图，outputNode=outputNode.mul(1).add(rgbShiftPass.mul(0))=outputNode

    // Dot Screen
    const dotScreenPass = dotScreen(outputNode)
    outputNode = outputNode.mul(float(1).sub(uDotScreenMix)).add(dotScreenPass.mul(uDotScreenMix))

    // 效果	        合成	                                原因
    // Bloom        原图 + 光晕*开关，【开启时=原图+特效】        附加层
    // RGB / Dot    原图*(1-t) + 效果*t，【开启时=特效】        整图替换，用 t 开关

    // Tint ≈ TintShader：color.rgb += uTint
    outputNode = outputNode.add(uTint)


    //自定义后期（用 TSL 节点写的全屏效果），不是把后面那些全换掉。
    const sceneTex = convertToTexture(outputNode) // ≈ tDiffuse
    const uStrength = uniform(float(0.1))

    outputNode = Fn(() => {
      const normalColor = texture(interfaceNormalMap, uv()).xyz.mul(2).sub(1)
      const newUv = uv().add(normalColor.xy.mul(uStrength)) // 也可用 time 做动画
      const finalColor = texture(sceneTex, newUv).toVar()
      const lightDirection = normalize(vec3(-1, 1, 0))
      const lightness = clamp(dot(normalColor, lightDirection), 0, 1)
      finalColor.rgb.addAssign(lightness.mul(2))
      //uv,左上角为 (0,0)，y 往下增大
      // finalColor.assign(vec3(uv().y,uv().y,uv().y))
      return finalColor
    })()


    // Tone + FXAA（替代 GammaCorrectionPass / SMAA）
    outputNode = renderOutput(outputNode) //和上面的outputColorTransform=false一起替代 GammaCorrectionPass
    outputNode = fxaa(outputNode) //和 renderOutput + outputColorTransform=false 无关
    //threeRenderer.antialias=true 和 末尾fxaa 解决后期的抗锯齿就够了

    //后期顺序：
    //场景 → 各种效果 → renderOutput → fxaa → 出屏

    renderPipeline.outputNode = outputNode

    setFrameRender?.(() => {
      renderPipeline?.render()
    })
  }

  const loaded = await loadModel()
  if (!loaded) createDemoMesh()

  await getInterfaceNormalMap()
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

    //数现代 TS/前端项目更常见 ?. 一行 + 再置 null；
    // 需要在同一分支里做多件事（dispose + 从场景移除 + 清引用）时再用 if。
    interfaceNormalMap?.dispose()
    interfaceNormalMap = null
  }

  return { dispose }
}
