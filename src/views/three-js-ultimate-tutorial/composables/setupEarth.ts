import * as THREE from 'three/webgpu'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import type { ShallowRef } from 'vue'
import gsap from 'gsap'
import { Pane } from 'tweakpane'
import {
  Fn,
  vec4,
  max,
  objectPosition,
  pow,
  screenSize,
  color,
  parallaxUV,
  instancedBufferAttribute,
  float,
  screenCoordinate,
  uniform,
  texture,
  smoothstep,
  distance,
  reflect,
  cameraPosition,
  select,
  remapClamp,
  remap,
  hash,
  step,
  mix,
  addAssign,
  mulAssign,
  negate,
  min,
  frontFacing,
  mul,
  oneMinus,
  mx_noise_float,
  mx_noise_vec3,
  positionLocal,
  rotate,
  normalize,
  normalWorld,
  time,
  uv,
  fwidth,
  dot,
  vec2,
  positionWorld,
  vec3,
  sin,
} from 'three/tsl'
import { getAmbientLight, getDirectionalLight, getPointLight } from '@/utils/tsl/classicLights'

type BeforeRenderHandle = (fn: () => void) => () => void

export interface CoffeeSmokeOptions {
  scene: ShallowRef<THREE.Scene | null>
  camera: ShallowRef<THREE.Camera | null>
  renderer: ShallowRef<THREE.WebGPURenderer | null>
  controls: ShallowRef<OrbitControls | null>
  onBeforeRender: BeforeRenderHandle
  registerObject
  unregisterObject
}

/** 与泵站一致：Draco 解码器放在 public/draco/gltf */
const DRACO_DECODER_PATH = '/draco/gltf/'

/** Journey 咖啡烟雾烘焙模型，放在 public/model/others/bakedModel.glb */
const SUZANNE_MODEL_URL = 'model/others/suzanne.glb'

/**
 * 咖啡烟雾场景：按泵站方式用 GLTFLoader + Draco 加载 baked 模型。
 */
export async function setupEarth(
  options: CoffeeSmokeOptions,
): Promise<{ dispose: () => void } | null> {
  const { scene } = options
  if (!scene.value) {
    console.error('[setupCoffeSmoke] scene is not ready')
    return null
  }

  const root = new THREE.Group()
  root.name = 'coffee-smoke'
  scene.value.add(root)
  root.position.set(2, 2, -3)

  let dracoLoader: DRACOLoader | null = null
  let suzanneScene: THREE.Group | THREE.Object3D | null = null
  const textureLoader = new THREE.TextureLoader()

  const createGltfLoader = (): GLTFLoader => {
    dracoLoader ??= new DRACOLoader()
    dracoLoader.setDecoderPath(DRACO_DECODER_PATH)

    const loader = new GLTFLoader()
    loader.setDRACOLoader(dracoLoader)
    return loader
  }

  const sunParams={
    position:{
      radius: 5,
      phi: Math.PI * 0.5,
      theta: -Math.PI * 0.5,
    },
    uColor:uniform(color(1,0,0)),
    uIntensity:uniform(float(1)),
    uDecay:uniform(float(0.1)),
  }

  const earthParams={
    atmosphere:{
      uDayColor:uniform(color('#00aaff')),
      uTwilightColor:uniform(color('#ff6600')),
    }
  }

  let earth:THREE.Mesh|null=null
  // const atmosphereColor=vec3(0,0,0) //atmosphere的colorNode里拿不到，是earthMaterial里的局部变量
  const createEarth=async ()=>{
    const earthDayMap = await textureLoader.loadAsync('/textures/earth/day.jpg')
    const earthNightMap = await textureLoader.loadAsync('/textures/earth/night.jpg')
    const earthSpecularCloudsMap = await textureLoader.loadAsync('/textures/earth/specularClouds.jpg')
    earthDayMap.wrapS = THREE.RepeatWrapping
    earthDayMap.wrapT = THREE.RepeatWrapping
    earthDayMap.colorSpace = THREE.SRGBColorSpace

    earthNightMap.wrapS = THREE.RepeatWrapping
    earthNightMap.wrapT = THREE.RepeatWrapping
    earthNightMap.colorSpace = THREE.SRGBColorSpace

    earthSpecularCloudsMap.wrapS = THREE.RepeatWrapping
    earthSpecularCloudsMap.wrapT = THREE.RepeatWrapping

    const earthGeometry = new THREE.SphereGeometry(4, 64, 64)
    const earthMaterial = new THREE.MeshBasicNodeMaterial({
      // side:THREE.DoubleSide
    })
    earth = new THREE.Mesh(earthGeometry, earthMaterial)
    root.add(earth)

    earthMaterial.colorNode=Fn(()=>{
      //texture=vec4
      const dayColor=texture(earthDayMap,uv()).rgb
      const nightColor=texture(earthNightMap,uv()).rgb

      const cloudsUv = parallaxUV(uv(), -0.02).xy
      const cloudsSample=texture(earthSpecularCloudsMap,cloudsUv).rgb
      const specularSample=texture(earthSpecularCloudsMap,uv()).rgb

      // const light=vec3(0,0,0)
      // const pointLight=getPointLight(
      //   vec3(1,1,1),objectPosition(sun),sunParams.uIntensity,sunParams.uDecay
      // )
      // light.addAssign(pointLight)
      const normalWorldDir=normalWorld.normalize()
      //objectPosition返回世界坐标
      const sunLightDir=objectPosition(sun).sub(objectPosition(earth)).normalize()
      const sunIntensity=sunLightDir.dot(normalWorldDir)

      const dayMix=sunIntensity
        .smoothstep(-0.25,0.5)
        // .smoothstep(float(-0.25).sub(sunParams.uDecay),0.5)
        // .mul(float(1).add(sunParams.uIntensity))
      const finalColor=dayMix.mix(nightColor,dayColor)

      const cloudsMix=cloudsSample.g.smoothstep(0.5,1.0).mul(dayMix)
      const cloudsColor=vec3(1,1,1)
      finalColor.assign(cloudsMix.mix(finalColor,cloudsColor))

      const viewDirection=positionWorld.sub(cameraPosition).normalize()
      const fresnel=viewDirection.dot(normalWorldDir).abs().oneMinus().pow(2)
      const atmosphereMix=sunIntensity.smoothstep(-0.5,1)
      //大气颜色
      const atmosphereColor=atmosphereMix.mix(
        earthParams.atmosphere.uTwilightColor,
        earthParams.atmosphere.uDayColor
      )
      // return atmosphereColor
      //大气和地面的形状区分：白色属于大气，黑色属于地面
      const atmosphereShape=atmosphereMix.mul(fresnel)
      finalColor.assign(atmosphereShape.mix(finalColor,atmosphereColor))
      // return vec3(atmosphereShape)
      // return finalColor

      const specular=specularSample.r
      //在你两边都已经 normalize 的前提下，reflect 的结果也是单位向量。
      const reflectionDir=sunLightDir.negate().reflect(normalWorldDir)
      const specularIntensity=reflectionDir.dot(viewDirection).negate().max(0).pow(30).mul(specular)

      //高光specularColor=specularColor*specularIntensity才对
      const specularColor=fresnel.mix(vec3(1,1,1),atmosphereColor)
      specularColor.assign(specularColor.mul(specularIntensity))

      //太阳在海面的镜面高光应接近白光/太阳色，不要乘地表 albedo。乘 finalColor 会把高光染成海水纹理色，看起来发闷。
      finalColor.addAssign(specularColor)

      return finalColor
      // return vec3(atmosphereShape)
    })()
  }

  const createAtmosphere=()=>{
    const atmosphereMaterial = new THREE.MeshBasicNodeMaterial({
      side:THREE.BackSide,
      transparent:true
    })
    const atmosphere = new THREE.Mesh(earth.geometry, atmosphereMaterial)
    atmosphere.scale.set(1.04, 1.04, 1.04)
    root.add(atmosphere)

    //colorNode / opacityNode 是两棵节点树；在一个 Fn 里算的 const 出不了这个闭包。varying 是顶点→片元，两边都在片元里算的话用不上。
    //tsl里BackSide 把法线翻了
    const normalWorldDir=normalWorld.normalize().negate()
    //objectPosition返回世界坐标
    const sunLightDir=objectPosition(sun).sub(objectPosition(earth)).normalize()
    const sunIntensity=sunLightDir.dot(normalWorldDir)
    const atmosphereMix=sunIntensity.smoothstep(-0.5,1)
    atmosphereMaterial.colorNode=Fn(()=>{
      //大气颜色
      const atmosphereColor=atmosphereMix.mix(
        earthParams.atmosphere.uTwilightColor,
        earthParams.atmosphere.uDayColor
      )
      //大气和地面的形状区分：白色属于大气，黑色属于地面
      // const atmosphereShape=atmosphereMix.mul(fresnel)
      // return vec4(atmosphereColor,atmosphereShape)
      return atmosphereColor
    })()

    atmosphereMaterial.opacityNode=Fn(()=> {
      const normalWorldDir=normalWorld.normalize().negate()
      const viewDirection=positionWorld.sub(cameraPosition).normalize()
      const backFresnel=viewDirection.dot(normalWorldDir).smoothstep(0, 0.5)

      //白天到黑天的alpha应更短时间内由1到0
      const dayAlpha = sunIntensity.smoothstep(-0.5, 0)
      return backFresnel.mul(
        // atmosphereMix,
        dayAlpha
      )
    })()
  }

  let sun:THREE.Mesh|null=null
  const syncPointHelperPosition = () => {
    sun.position.setFromSphericalCoords(
      sunParams.position.radius,
      sunParams.position.phi,
      sunParams.position.theta,
    )
    // 若有灯光/uniform 方向，这里一并更新
  }
  const createSun=()=>{
    sun = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.1, 2),
      new THREE.MeshBasicNodeMaterial()
    )
    // sun.position.setFromSphericalCoords(5, sunParams.position.phi.value, sunParams.position.theta.value)
    // const sunPosition = new THREE.Vector3().setFromSphericalCoords(
    // sunParams.position.radius,
    //   sunParams.position.phi,
    //   sunParams.position.theta,
    // )
    // sun.position.copy(sunPosition)
    syncPointHelperPosition()
    root.add(sun)
  }
  createSun()

  try {
    await createEarth()
    createAtmosphere()
  } catch (error) {
    console.error('[setupCoffeSmoke] failed to load bakedModel', {
      url: SUZANNE_MODEL_URL,
      error,
    })
  }

  let paneContainer=null
  let sunEarthPane=null
  const createPane = () => {
    //不会自动清掉。 局部变量出作用域，只是 JS 里没名字了；DOM 和 Pane 内部监听还挂着。
    paneContainer = document.createElement('div')
    Object.assign(paneContainer.style, {
      position: 'fixed',
      top: '100px',
      right: '8px',
      // zIndex: '1000',
    })
    document.body.appendChild(paneContainer)

    sunEarthPane = new Pane({ title: 'SunEarth', container:paneContainer })

    const sunFolder = sunEarthPane.addFolder({ title: 'Sun' })
    sunFolder.addBinding(sunParams.uIntensity, 'value', {
      label: 'uIntensity',
      min: 0,
      max: 2,
      step: 0.01,
    })
    sunFolder.addBinding(sunParams.uDecay, 'value', {
      label: 'uDecay',
      min: 0,
      max: 1,
      step: 0.01,
    })
    sunFolder.addBinding(sunParams.position, 'radius', {
      label: 'radius',
      min: 0,
      max: 10,
      step: 0.1,
    }).on('change', syncPointHelperPosition)
    sunFolder.addBinding(sunParams.position, 'phi', {
      label: 'phi',
      min: 0,
      max: 2*Math.PI, // 极角
      step: 0.01,
    }).on('change', syncPointHelperPosition)
    sunFolder.addBinding(sunParams.position, 'theta', {
      label: 'theta',
      min: -Math.PI,
      max: Math.PI,
      step: 0.01,
    }).on('change', syncPointHelperPosition)

    const earthFolder = sunEarthPane.addFolder({ title: 'Earth' })
    earthFolder.addBinding(earthParams.atmosphere.uDayColor, 'value', {
      label: 'uDayColor',
      color: { type: 'float' },
    })
    earthFolder.addBinding(earthParams.atmosphere.uTwilightColor, 'value', {
      label: 'uTwilightColor',
      color: { type: 'float' },
    })
  }
  createPane()

  const rotateEarth=(elapsed)=>{
    earth.rotation.y=elapsed * 0.2
  }

  const timer = new THREE.Timer()
  timer.connect(document)
  const unsubscribeBeforeRender = options.onBeforeRender(() => {
    timer.update()
    const elapsed = timer.getElapsed()
    rotateEarth(elapsed)
  })

  const disposeObject3D = (object: THREE.Object3D): void => {
    object.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return
      child.geometry?.dispose()
      const materials = Array.isArray(child.material) ? child.material : [child.material]
      materials.forEach((material) => {
        if (!material) return
        // 与泵站一致：扫材质上所有 Texture，再 dispose material
        Object.values(material).forEach((value) => {
          if (value instanceof THREE.Texture) value.dispose()
        })
        material.dispose()
      })
    })
  }

  const dispose = (): void => {
    if (suzanneScene) {
      root.remove(suzanneScene)
      disposeObject3D(suzanneScene)
      suzanneScene = null
    }

    unsubscribeBeforeRender()
    scene.value?.remove(root)
    dracoLoader?.dispose()
    dracoLoader = null

    if (sunEarthPane) {
      pane.dispose()
    }
    if (paneContainer) {
      paneContainer.remove()
    }
  }

  return { dispose }
}
