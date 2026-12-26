import * as THREE from 'three/webgpu'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { Inspector } from 'three/addons/inspector/Inspector.js'
import { useThrottleFn } from '@vueuse/core'
import { onUnmounted, ref, shallowRef } from 'vue'

/** 与 scene 初始底色一致，天空盒加载前 / resize 清屏时不透出页面白底 */
//不会作用在实体上
const SCENE_CLEAR_COLOR = 0x0b1220
// const SCENE_CLEAR_COLOR = 'red'
// const SCENE_CLEAR_COLOR = '#ffffff'

/** public/textures/cloud_sunset：CubeTexture 顺序 px, nx, py, ny, pz, nz */
// const CLOUD_SUNSET_CUBE_URLS = [
//   '/textures/cloud_sunset/Cold_Sunset__Cam_2_Left+X.png',
//   '/textures/cloud_sunset/Cold_Sunset__Cam_3_Right-X.png',
//   '/textures/cloud_sunset/Cold_Sunset__Cam_4_Up+Y.png',
//   '/textures/cloud_sunset/Cold_Sunset__Cam_5_Down-Y.png',
//   '/textures/cloud_sunset/Cold_Sunset__Cam_0_Front+Z.png',
//   '/textures/cloud_sunset/Cold_Sunset__Cam_1_Back-Z.png',
// ] as const

const CLOUD_SUNSET_CUBE_URLS = [
    '/environmentMaps/0/px.png',
    '/environmentMaps/0/nx.png',
    '/environmentMaps/0/py.png',
    '/environmentMaps/0/ny.png',
    '/environmentMaps/0/pz.png',
    '/environmentMaps/0/nz.png'
] as const

/** 窗口拖拽中合并 setSize，减轻重建导致的闪白 */
const RESIZE_THROTTLE_MS = 100

const TONE_MAPPING_LIST = {
  None: THREE.NoToneMapping,
  Linear: THREE.LinearToneMapping,
  Reinhard: THREE.ReinhardToneMapping,
  Cineon: THREE.CineonToneMapping,
  ACESFilmic: THREE.ACESFilmicToneMapping,
  AgX: THREE.AgXToneMapping,
  Neutral: THREE.NeutralToneMapping,
} as const

type ToneMappingName = keyof typeof TONE_MAPPING_LIST

/** Inspector 面板：切换 toneMapping / exposure（与 Journey webgpu 示例同套路） */
const setupToneMappingGui = (threeRenderer: THREE.WebGPURenderer): void => {
  const toneMapping = {
    value: 'Cineon' as ToneMappingName,
  }
  threeRenderer.toneMapping = TONE_MAPPING_LIST[toneMapping.value]
  threeRenderer.toneMappingExposure = 1.5

  const inspector = threeRenderer.inspector
  if (!inspector?.createParameters) return

  const rendererGui = inspector.createParameters('Renderer')
  rendererGui
    //监视 toneMapping.value，选项是 ['None','Linear',...] → 画出下拉框。
    //toneMapping.value=自动更新为所选值
    .add(toneMapping, 'value', Object.keys(TONE_MAPPING_LIST))
    //面板上显示的标签名（默认会显示 value，不好看）。
    .name('toneMapping')
    //下拉一变，把名字映射成 Three 常量写进 renderer。
    .onChange((value: ToneMappingName) => {
      //value属于TONE_MAPPING_LIST的keys
      threeRenderer.toneMapping = TONE_MAPPING_LIST[value]
    })
  //给 Inspector 加一块「色调映射」调试面板，运行时切换算法和曝光。
  //threeRenderer.toneMappingExposure=float
  rendererGui.add(threeRenderer, 'toneMappingExposure', 0.1, 10, 0.01)
}

export function useThreeScene() {
  const containerRef = ref<HTMLElement | null>(null)
  const scene = shallowRef<THREE.Scene | null>(null)
  const camera = shallowRef<THREE.PerspectiveCamera | null>(null)
  const renderer = shallowRef<THREE.WebGPURenderer | null>(null)
  const controls = shallowRef<OrbitControls | null>(null)

  let resizeObserver: ResizeObserver | null = null
  let skyCubeTexture: THREE.CubeTexture | null = null
  /** 每帧渲染前回调（如更新 shader uniform）；存的是回调，不是取消函数 */
  const beforeRenderFns: Array<() => void> = []
  /** 容器尺寸变化后回调；参数是 canvas CSS 像素，不是 window */
  const resizeFns: Array<(width: number, height: number) => void> = []
  /** 覆盖默认 renderer.render；后处理时改为 renderPipeline.render() */
  let frameRender: (() => void) | null = null

  const setFrameRender = (fn: (() => void) | null): void => {
    frameRender = fn
  }

  /**
   * 登记每帧渲染前要跑的回调（subscribe → 返回 unsubscribe）。
   * 用于 setupSinCos 的 setOffset 等，不必 mitt / 构造函数。
   */
  const onBeforeRender = (fn: () => void): (() => void) => {
    beforeRenderFns.push(fn)
    return () => {
      const index = beforeRenderFns.indexOf(fn)
      if (index >= 0) beforeRenderFns.splice(index, 1)
    }
  }

  /**
   * 登记 resize 回调，签名与 onBeforeRender 相同：subscribe → unsubscribe。
   * 订阅时立刻用当前容器尺寸调一次（setup 在 initScene 之后，首帧 ResizeObserver 可能已经错过）。
   */
  const onResize = (fn: (width: number, height: number) => void): (() => void) => {
    resizeFns.push(fn)
    const container = containerRef.value
    if (container && container.clientWidth > 0 && container.clientHeight > 0) {
      fn(container.clientWidth, container.clientHeight)
    }
    return () => {
      const index = resizeFns.indexOf(fn)
      if (index >= 0) resizeFns.splice(index, 1)
    }
  }

  const handleResize = (): void => {
    const container = containerRef.value
    if (!container || !camera.value || !renderer.value) return

    const { clientWidth, clientHeight } = container
    if (clientWidth === 0 || clientHeight === 0) return

    camera.value.aspect = clientWidth / clientHeight
    camera.value.updateProjectionMatrix()
    // false：不写 canvas inline 宽高，避免和 CSS 100% 打架触发 ResizeObserver 抖动
    renderer.value.setSize(clientWidth, clientHeight, false)
    for (let i = 0; i < resizeFns.length; i++) {
      resizeFns[i](clientWidth, clientHeight)
    }
  }

  const throttledHandleResize = useThrottleFn(handleResize, RESIZE_THROTTLE_MS, true, true)

  const tick = (): void => {
    if (!renderer.value || !scene.value || !camera.value) return
    if (controls.value?.enabled) {
      controls.value.update()
    }
    for (let i = 0; i < beforeRenderFns.length; i++) {
      beforeRenderFns[i]()
    }
    if (frameRender) {
      frameRender()
    } else {
      renderer.value.render(scene.value, camera.value)
    }
  }

  /**
   * WebGPU 设备申请是异步的，必须 await init() 后再开始渲染 / 读 backend。
   * setAnimationLoop 也会在首帧前自动 init；这里显式 await，方便立刻 console.log(backend)。
   */
  const initScene = async (): Promise<void> => {
    const container = containerRef.value
    if (!container) {
      console.error('[useThreeScene] containerRef is not bound')
      return
    }

    const width = container.clientWidth || window.innerWidth
    const height = container.clientHeight || window.innerHeight

    const threeScene = new THREE.Scene()
    threeScene.background = new THREE.Color(SCENE_CLEAR_COLOR)
    scene.value = threeScene

    new THREE.CubeTextureLoader().load(
      [...CLOUD_SUNSET_CUBE_URLS],
      (cubeTexture) => {
        if (scene.value !== threeScene) {
          cubeTexture.dispose()
          return
        }
        cubeTexture.colorSpace = THREE.SRGBColorSpace
        skyCubeTexture?.dispose()
        skyCubeTexture = cubeTexture
        threeScene.background = cubeTexture
        //Standard/Physical的Material / 反射 + 环境漫反，可用 envMapIntensity 调
        threeScene.environment = cubeTexture
      },
      undefined,
      (error) => {
        console.error('[useThreeScene] failed to load skybox', CLOUD_SUNSET_CUBE_URLS, error)
      },
    )
    //参数三:camera.near,参数四:camera.far
    const threeCamera = new THREE.PerspectiveCamera(45, width / height, 0.1, 2000)
    // threeCamera.position.set(5, 5, 10)
    // threeCamera.lookAt(5, 5, 0)

    // threeCamera.position.set(5, 4, 5)
    // threeCamera.lookAt(0, 1, 0)
    // threeCamera.position.set(1, 2, 10)
    threeCamera.position.set(1, 5, 10)
    threeCamera.lookAt(1, 2, 0)

    // threeCamera.position.set(3, 5, 3)
    // threeCamera.lookAt(0, 2.5, 0)
    // threeCamera.position.set(0, 2, 3)
    // threeCamera.lookAt(0, 0.5, 0)

    const threeRenderer = new THREE.WebGPURenderer({
      antialias: true,
      alpha: false,
    })
    threeRenderer.setClearColor(SCENE_CLEAR_COLOR, 1)

    //setPixelRatio：设置 Three 渲染器画布绘制缓冲相对页面上 CSS 尺寸的像素比。
    // Math.min(devicePixelRatio, 2)：尽量跟屏幕走，最高不超过 2。

    //devicePixelRatio（DPR） 是啥:若dpr=2，则一个css像素(px)的边长对应2个物理像素(单边的像素个数)，面积上是2*2=4个物理像素
    // 物理像素 / CSS 像素的比=DPR=实际渲染缓冲（1600*1200）/画布尺寸（800*600）=4。
    // 例如逻辑画布 800×600：
    //
    // DPR	实际渲染缓冲
    // 1    800×600
    // 2    1600×1200（约 4 倍 片元）
    // 3    2400×1800（约 9 倍 片元）
    threeRenderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    //渲染缓冲宽高（CSS 像素）。第三个参数 false：
    // 不改 canvas 的 inline 样式宽高，
    // 交给你 CSS（如 width:100%）控制显示尺寸，
    // 避免和 ResizeObserver 打架
    threeRenderer.setSize(width, height, false)
    // WebGPURenderer 继承 Renderer，outputColorSpace 仍可用
    threeRenderer.outputColorSpace = THREE.SRGBColorSpace
    threeRenderer.shadowMap.enabled = true
    threeRenderer.shadowMap.type = THREE.PCFShadowMap
    // Inspector 挂在 renderer 上，开发时看 FPS / 参数 / TSL；业务页可去掉
    threeRenderer.inspector = new Inspector()
    // setupToneMappingGui(threeRenderer)
    container.appendChild(threeRenderer.domElement)

    // threeRenderer.inspector.profiler.toggleButton.style.top = '65px'   // 默认 15px + 顶栏
    // threeRenderer.inspector.profiler.miniPanel.style.top = '110px'    // 默认 60px，一起挪

    await threeRenderer.init()
    console.log('[useThreeScene] backend', threeRenderer.backend)

    const orbitControls = new OrbitControls(threeCamera, threeRenderer.domElement)
    orbitControls.enableDamping = true
    orbitControls.dampingFactor = 0.05
    // orbitControls.target.set(0, 1, 0)
    orbitControls.target.set(1, 2, 0)
    orbitControls.update()

    // 环境光太亮会把阴影冲掉，略压暗以看出 knot 投影
    // const ambientLight = new THREE.AmbientLight(0xffffff, 0.35)
    // const directionalLight = new THREE.DirectionalLight(0xffffff, 2.5)
    // directionalLight.position.set(5, 8, 3)
    // directionalLight.castShadow = true
    // directionalLight.shadow.mapSize.set(2048, 2048)
    // directionalLight.shadow.camera.near = 0.5
    // directionalLight.shadow.camera.far = 30
    // directionalLight.shadow.camera.left = -8
    // directionalLight.shadow.camera.right = 8
    // directionalLight.shadow.camera.top = 8
    // directionalLight.shadow.camera.bottom = -8
    // directionalLight.shadow.bias = -0.0001

    // const ambientLight = new THREE.AmbientLight(0xb870ff, 2.6)
    // const directionalLight = new THREE.DirectionalLight(0xff9147, 9.2)

    //参数2：亮度
    const ambientLight = new THREE.AmbientLight(0x00aaff, 1.65)
    const directionalLight = new THREE.DirectionalLight(0xffffff, 2)
    directionalLight.castShadow = true
    // directionalLight.position.set(2, 1.1, -1.75).normalize().multiplyScalar(10)
    directionalLight.position.set(2, 1.1, 2).normalize().multiplyScalar(10)
    directionalLight.shadow.camera.top = 10
    directionalLight.shadow.camera.right = 10
    directionalLight.shadow.camera.bottom = -10
    directionalLight.shadow.camera.left = -10
    directionalLight.shadow.camera.near = 0.01
    directionalLight.shadow.camera.far = 20
    directionalLight.shadow.radius = 5
    directionalLight.shadow.normalBias = 0.1

    threeScene.add(ambientLight, directionalLight)

    const directionalLightHelper = new THREE.DirectionalLightHelper( directionalLight, 5 );
    threeScene.add( directionalLightHelper );

    const axesHelper = new THREE.AxesHelper(5)
    threeScene.add(axesHelper)

    camera.value = threeCamera
    renderer.value = threeRenderer
    controls.value = orbitControls

    resizeObserver = new ResizeObserver(() => {
      throttledHandleResize()
    })
    resizeObserver.observe(container)

    // setAnimationLoop 会在首帧前确保已 init；这里已 await，行为与 RAF 等价且便于销毁
    threeRenderer.setAnimationLoop(tick)
  }

  const destroyScene = (): void => {
    // 先停循环，避免 Inspector 在 dispose 后还 begin/finish
    if (renderer.value) {
      renderer.value.setAnimationLoop(null)
    }

    resizeObserver?.disconnect()
    resizeObserver = null
    beforeRenderFns.length = 0
    resizeFns.length = 0
    frameRender = null

    controls.value?.dispose()
    controls.value = null

    if (renderer.value) {
      // Renderer.inspector setter 在 value===null 时仍会调用 null.setRenderer(this) 报错
      // 正确拆法：先 inspector.setRenderer(null)，再清内部引用，不要 renderer.inspector = null
      const inspector = renderer.value.inspector
      if (inspector) {
        inspector.setRenderer(null)
        inspector.domElement?.remove()
      }

      const canvas = renderer.value.domElement
      canvas.parentElement?.removeChild(canvas)
      renderer.value.dispose()
      renderer.value = null
    }

    if (scene.value) {
      scene.value.background = null
      scene.value.clear()
      scene.value = null
    }
    skyCubeTexture?.dispose()
    skyCubeTexture = null
    camera.value = null
  }

  onUnmounted(() => {
    destroyScene()
  })

  return {
    containerRef,
    scene,
    camera,
    renderer,
    controls,
    onBeforeRender,
    onResize,
    setFrameRender,
    initScene,
    destroyScene,
  }
}
