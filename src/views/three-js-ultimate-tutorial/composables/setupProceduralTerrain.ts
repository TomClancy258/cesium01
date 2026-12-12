import * as THREE from 'three/webgpu'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { SUBTRACTION, Evaluator, Brush } from 'three-bvh-csg'
import type { ShallowRef } from 'vue'
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js'
import { Pane } from 'tweakpane'
import {
  Fn,
  vec4,
  atan,
  tangentLocal,
  bitangentLocal,
  normalLocal,
  max,
  varying,
  sign,
  transformNormalToView,
  range,
  rand,
  objectPosition,
  pow,
  instanceIndex,
  deltaTime,
  PI,
  TWO_PI,
  materialColor,
  greaterThan,
  lessThanEqual,
  length,
  Discard,
  If,
  Else,
  screenSize,
  color,
  not,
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
  instancedArray,
  fwidth,
  dot,
  vec2,
  positionWorld,
  vec3,
  sin,
} from 'three/tsl'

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

const DRACO_DECODER_PATH = '/draco/gltf/'

/**
 * 批次 1：油轮顶点 → 静态粒子点云（尚无 GPGPU / compute 流场）
 * 对应 Journey：baseGeometry + Points 显示；下一档再上 instancedArray + compute
 */
export async function setupProceduralTerrain(
  options: CoffeeSmokeOptions,
): Promise<{ dispose: () => void } | null> {
  const { scene } = options
  if (!scene.value) {
    console.error('[setupGpgpuFlowFieldParticlesPhaseOneTwo] scene is not ready')
    return null
  }

  const root = new THREE.Group()
  root.name = 'gpgpu-flow-field-particles'
  scene.value.add(root)
  root.position.set(2, -2, -3)

  let dracoLoader: DRACOLoader | null = null

  const createGltfLoader = (): GLTFLoader => {
    dracoLoader ??= new DRACOLoader()
    dracoLoader.setDecoderPath(DRACO_DECODER_PATH)
    const loader = new GLTFLoader()
    loader.setDRACOLoader(dracoLoader)
    return loader
  }

  let modelScene: THREE.Group | THREE.Object3D | null = null

  const loadModel = async (): Promise<void> => {
    const loader = createGltfLoader()
    const gltf = await loader.loadAsync('model/others/gears.glb')
    // const gltfs = await loader.loadAsync('model/others/models.glb')
    // const robotGltf = await loader.loadAsync('model/others/robot.glb')

    gltf.scene.name = 'gears'
    modelScene = gltf.scene

    root.add(modelScene)
  }

  const sliceParams={
    uStart:uniform(float(0.2)),
    uArc:uniform(float(0.3))
  }

  const createPlane = () => {
    let geometry=new THREE.PlaneGeometry(10, 10, 512,512)
    // geometry.deleteAttribute('uv')
    // geometry.deleteAttribute('normal')

    //把位置几乎重合的顶点焊成同一个 → 生成 index 【IcosahedronGeometry无index，所以它需要这一步】
    // geometry = mergeVertices(geometry)
    //要求：index + position + normal + uv，plane/sphere自带index，所以不写上面mergeVertices都行
    geometry.computeTangents()
    geometry.rotateX(- Math.PI * 0.5)

    const material=new THREE.MeshStandardNodeMaterial({
      metalness: 0,
      roughness: 0.5,
      color: '#85d534'
    })
    const plane = new THREE.Mesh(
      geometry,
      material,
    )
    plane.receiveShadow = true
    plane.castShadow = true
    //相对父节点root中心的平移
    // plane.position.x = -4
    // plane.position.y = -3
    // plane.position.z = -4
    //lookAt才是朝向/旋转
    plane.lookAt(new THREE.Vector3(0, 0, 0))
    root.add(plane)

    const terrainSpeed=time.mul(0.1)

    const getElevation=Fn(([position=vec2(0,0)])=>{
      const warpedPosition=position.toVar()
      const warpFrequency=float(0.5)
      const warpStrength=float(0.3)
      warpedPosition.addAssign(terrainSpeed)//===不在warpedPosition上加，在每个mx_noise_float的warpedPosition.add(terrainSpeed).mul(warpFrequency)
      const warp=mx_noise_float(warpedPosition.mul(warpFrequency)).mul(warpStrength)
      // const warp=mx_noise_float(vec3(warpedPosition.mul(warpFrequency),terrainSpeed)).mul(warpStrength)
      warpedPosition.addAssign(warp)

      //这就是同一种手法：domain warp（域扭曲）——先用噪声拧采样坐标，再用拧过的坐标去采真正的高度/位移。

      const elevationFrequency=float(0.5)
      const elevation=mx_noise_float(warpedPosition.mul(elevationFrequency)).div(2)
      elevation.addAssign(mx_noise_float(warpedPosition.mul(elevationFrequency.mul(2))).div(4))
      elevation.addAssign(mx_noise_float(warpedPosition.mul(elevationFrequency.mul(4))).div(8))

      // const elevation=mx_noise_float(vec3(warpedPosition.mul(elevationFrequency),terrainSpeed)).div(2)
      // elevation.addAssign(mx_noise_float(vec3(warpedPosition.mul(elevationFrequency.mul(2)),terrainSpeed)).div(4))
      // elevation.addAssign(mx_noise_float(vec3(warpedPosition.mul(elevationFrequency.mul(4)),terrainSpeed)).div(8))

      //方法	                                    噪声输入	                观感
      // 1 warpedPosition += s，再 noise(p·f)   (p+s)·f = p·f + s·f     整块地形平移（课）
      // 2 noise(p·f + s)                       p·f + s                也在平移，但各 octave 滚速不跟 f 成比例
      // 3 noise((p+s)·f)                       (p+s)·f = p·f + s·f    和 1 等价
      // 4 noise(vec3(p·f, s))                  2D 位置 + 时间当第 3 轴   原地起伏/沸腾，不是横向滑

      const elevationStrength=float(5)
      const sign=elevation.sign()
      const elevationVal=elevation.abs()
      elevation.assign(
        elevationVal
          .pow(2)
          .mul(sign)
          .mul(elevationStrength)
      )
      return elevation
    })

    const vElevationNormal=varying(vec3(0,0,0))
    // const vPositionY=varying(float(0))
    const vPosition=varying(vec3(0,0,0))
    const vUpDot=varying(float(0))

    material.positionNode=Fn(()=>{
      const positionFromLocal=positionLocal.toVar()
      const elevation=getElevation(positionFromLocal.xz)
      positionFromLocal.y.addAssign(elevation)

      const shift=float(0.01)
      //下面positionFromLocal已经有高度y了，相当于positionA/B多的y加了前者的y
      // const positionA=positionLocal.add(vec3(shift,0,0)).toVar()
      // const positionB=positionLocal.add(vec3(0,0,shift.negate())).toVar()

      //tangentLocal是指向x轴正方向,bitangentLocal是指向z轴负方向
      const positionA=positionLocal.add(tangentLocal.mul(shift)).toVar()
      const positionB=positionLocal.add(bitangentLocal.mul(shift)).toVar()
      positionA.y.addAssign(getElevation(positionA.xz))
      positionB.y.addAssign(getElevation(positionB.xz))
      const toA=positionA.sub(positionFromLocal).normalize()
      const toB=positionB.sub(positionFromLocal).normalize()
      //cross结果不一定是归一化向量
      const normalFromLocal=toA.cross(toB).normalize()
      vElevationNormal.assign(normalFromLocal)
      //参数可改改为positionFromLocal.add(vec3(terrainSpeed,0,terrainSpeed))
      //colorNode里的noise_float就不xz.add(terrainSpeed)，稍微更省性能
      vPosition.assign(positionFromLocal)
      // vPositionY.assign(positionFromLocal.y)
      //positionFromLocal.y.assign(xxx)          // 只改本地副本，varying 仍是旧值

      //dot 很便宜，但片元次数可以是顶点的几十倍以上，所以同款廉价运算放顶点更划算。
      //片元要插值计算
      vUpDot.assign(vElevationNormal.dot(vec3(0,1,0)))
      return positionFromLocal
    })()

    material.normalNode=Fn(()=>{
      return transformNormalToView(vElevationNormal)
    })()

    material.colorNode=Fn(()=>{
      const deepWaterColor=color('#002b3d')
      const surfaceWaterColor=color('#66a8ff')
      const sandColor=color('#ffe894')
      const grassColor=color('#85d534')
      const snowColor=color('#ffffff')
      const rockColor=color('#bfbd8d')

      const altitudeAA=max(fwidth(vPosition.y),0.002)

      const water=vPosition.y.smoothstep(-1,-0.1)
      //别用color当变量名
      const finalColor=water.mix(deepWaterColor,surfaceWaterColor)

      const sandStart=float(-0.1)
      const sand=vPosition.y.smoothstep(sandStart.sub(altitudeAA),sandStart.add(altitudeAA))
      finalColor.assign(sand.mix(finalColor,sandColor))

      const grassStart=float(0)
      const grass=vPosition.y.smoothstep(grassStart.sub(altitudeAA),grassStart.add(altitudeAA))
      finalColor.assign(grass.mix(finalColor,grassColor))

      //	     Grass	        Rock（课）
      //依据    主要看[高度 y]   [坡度]：vUpDot = dot(normal, up)，即矮的山坡度高的话也会有岩石，类似于polygon，法线从斜坡最陡的地方（垂直于y轴）开始逐渐平行于y轴，则vUpDot越来越大（接近1）
      //观感    某海拔以上铺草    陡坡露石头，平地仍是草/雪
      const slopPolygonOuter=float(0.8) //坡度为基准
      // const slopStart=grassStart //海拔即position.y为基准
      const slopAA=max(fwidth(vUpDot),0.002)
      // const rock=step(vUpDot,slopEnd) //坡度<0.8的斜坡显示岩石，水里、草的斜坡上都会有，硬切
      const rock=vUpDot.smoothstep(slopPolygonOuter.sub(slopAA),slopPolygonOuter.add(slopAA)).oneMinus()
      rock.mulAssign(grass) //草的start下面的坡度<0.8的斜坡不显示岩石
      finalColor.assign(rock.mix(finalColor,rockColor))

      const snowStart=float(0.45)
      snowStart.addAssign(mx_noise_float(vPosition.xz.add(terrainSpeed).mul(15)).mul(0.1))
      const snow=vPosition.y.smoothstep(snowStart.sub(altitudeAA),snowStart.add(altitudeAA))
      finalColor.assign(snow.mix(finalColor,snowColor))

      return finalColor
    })()
  }

  /** 大盒减小盒 → 中空边框；只 evaluate 一次 */
  const createBoard = () => {
    const boardFill = new Brush(new THREE.BoxGeometry(11, 2, 11))
    const boardHole = new Brush(new THREE.BoxGeometry(10, 2.1, 10))
    boardFill.updateMatrixWorld()
    boardHole.updateMatrixWorld()

    const evaluator = new Evaluator()
    const board = evaluator.evaluate(boardFill, boardHole, SUBTRACTION)
    board.geometry.clearGroups()
    board.material = new THREE.MeshStandardNodeMaterial({
      color: '#ffffff',
      metalness: 0,
      roughness: 0.3,
    })
    board.castShadow = true
    board.receiveShadow = true
    root.add(board)
  }

  const createWater=()=>{
    const water = new THREE.Mesh(
      new THREE.PlaneGeometry(10, 10, 1, 1),
      new THREE.MeshPhysicalMaterial({
        //MeshPhysicalMaterial 的透射：光穿过表面（玻璃/清水）。
        //transmission
        // 0            不透，普通实心
        // 1            全透射，能透过看见后面（再加 roughness、环境/场景才像水）
        transmission: 1,
        roughness: 0.3
      })
    )
    water.rotation.x = - Math.PI * 0.5
    water.position.y = - 0.1
    root.add(water)
  }

  try {
    // await loadModel()
    createPlane()
    createBoard()
    createWater()
  } catch (error) {
    console.error('[setupProceduralTerrain]', error)
  }

  const timer = new THREE.Timer()
  timer.connect(document)
  const unsubscribeBeforeRender = options.onBeforeRender(() => {
    timer.update()

  })

  let paneContainer: HTMLDivElement | null = null
  let slicePane: Pane | null = null
  const createPane = () => {
    paneContainer = document.createElement('div')
    Object.assign(paneContainer.style, {
      position: 'fixed',
      top: '100px',
      right: '8px',
    })
    document.body.appendChild(paneContainer)

    slicePane = new Pane({ title: 'SlicePane', container: paneContainer })
    const folder = slicePane.addFolder({ title: 'Slice' })
    folder.addBinding(sliceParams.uStart, 'value', {
      label: 'uStart',
      min: 0,
      max: 1,
      step: 0.01,
    })
    folder.addBinding(sliceParams.uArc, 'value', {
      label: 'uArc',
      min: 0,
      max: 1,
      step: 0.01,
    })
  }
  // createPane()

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
    unsubscribeBeforeRender()

    if (modelScene) {
      modelScene.removeFromParent()
      disposeObject3D(modelScene)
      modelScene = null
    }

    disposeObject3D(root)
    scene.value?.remove(root)

    dracoLoader?.dispose()
    dracoLoader = null

    slicePane?.dispose()
    slicePane = null
    paneContainer?.remove()
    paneContainer = null
  }

  return { dispose }
}
