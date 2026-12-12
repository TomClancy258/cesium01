import * as THREE from 'three/webgpu'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import type { ShallowRef } from 'vue'
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js'
import { Pane } from 'tweakpane'
import {
  Fn,
  vec4,
  tangentLocal,
  bitangentLocal,
  normalLocal,
  max,
  varying,
  transformNormalToView,
  range,
  rand,
  objectPosition,
  pow,
  instanceIndex,
  deltaTime,
  greaterThan,
  length,
  Discard,
  If,
  Else,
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
export async function setupWobblySphere(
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
  root.position.set(2, 2, -3)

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
    const gltf = await loader.loadAsync('model/ship/oil-tanker-dilapidation.glb')
    // const gltfs = await loader.loadAsync('model/others/models.glb')
    // const robotGltf = await loader.loadAsync('model/others/robot.glb')

    gltf.scene.name = 'oil-tanker'
    // const ship:THREE.Mesh = gltf.scene.children[0] as THREE.Mesh
    const ship = gltf.scene.children[0] as THREE.Mesh //better

    const attributes = ship.geometry.attributes
    const count = attributes.position.count
    const positionArray = attributes.position.array
    const colorArray = attributes.color.array

    // disposeObject3D(gltf.scene)
  }

  const sphere={
    mesh:null,
    params:{

    }
  }
  const createSphere=()=>{
    let geometry = new THREE.IcosahedronGeometry(2.5, 50)
    geometry = mergeVertices(geometry)
    geometry.computeTangents()
    // console.log("geometry", geometry);
    //能投射，默认不能接收阴影。
    const material=new THREE.MeshStandardNodeMaterial({
    })
    sphere.mesh= new THREE.Mesh(geometry, material)
    sphere.mesh.receiveShadow = true
    sphere.mesh.castShadow = true

    root.add(sphere.mesh)


    // const getWobble=Fn(([positionFromLocal=vec3(0,0,0)])=>{
    //   const bigWobbleFrequency=float(1)
    //   const bigWobbleStrength=float(1)
    //   const bigWobbleSpeed=float(0.1)
    //   const bigWobble=mx_noise_float(
    //     positionFromLocal
    //       .mul(bigWobbleFrequency)
    //       .add(time.mul(bigWobbleSpeed))
    //   ).mul(bigWobbleStrength)
    //
    //   const smallWobbleFrequency=float(1.5)
    //   const smallWobbleStrength=float(0.4)
    //   const smallWobbleSpeed=float(0.3)
    //   const smallWobble=mx_noise_float(
    //     positionFromLocal
    //       .mul(smallWobbleFrequency)
    //       .add(time.mul(smallWobbleSpeed))
    //   ).mul(smallWobbleStrength)
    //
    //   const wobble=bigWobble.add(smallWobble)
    //   return wobble
    // })

    //	        更适合
    // 第一种     简单多层 bump、好调「大波 + 小波」幅度
    // 第二种    复刻 Journey Wobble、表面更「拧」、有二次扭曲感

    const getWobble=Fn(([positionFromLocal=vec3(0,0,0)])=>{ //浅拷贝
      const warpedPosition=positionFromLocal.toVar()
      const bigWobbleFrequency=float(1)
      const bigWobbleStrength=float(1)
      const bigWobbleSpeed=float(0.1)
      const bigWobble=mx_noise_float(
        positionFromLocal
          .mul(bigWobbleFrequency)
          .add(time.mul(bigWobbleSpeed))
      ).mul(bigWobbleStrength)
      warpedPosition.addAssign(bigWobble)
      //positionFromLocal.addAssign(bigWobble)//会直接修改传过来的实参

     //这就是同一种手法：domain warp（域扭曲）——先用噪声拧采样坐标，再用拧过的坐标去采真正的高度/位移。

      const smallWobbleFrequency=float(1.5)
      const smallWobbleStrength=float(0.4)
      const smallWobbleSpeed=float(0.3)
      const smallWobble=mx_noise_float(
        warpedPosition
          .mul(smallWobbleFrequency)
          .add(time.mul(smallWobbleSpeed))
      ).mul(smallWobbleStrength)



      return smallWobble
    })

    const vWobbleNormal = varying(vec3(0, 1, 0), 'vWobbleNormal')

    material.positionNode=Fn(()=>{
      // const normalWorldDir=normalWorld.normalize()
      const normalLocalDir=normalLocal.normalize()
      const positionFromLocal=positionLocal.toVar()
      const shift=float(0.01)
      const positionA=positionLocal.add(
        shift.mul(tangentLocal)
      ).toVar()
      const positionB=positionLocal.add(
        shift.mul(bitangentLocal)
      ).toVar()
      //表面	                        邻点怎么偏
      //球 / 任意弯曲网格（沿法线挤）   tangentLocal / bitangentLocal （上面）
      //平面高度场（海面只改 y）        固定轴 +X、-Z 就行 （下面）

      //总结：轴统一 + 底面是平的参数域 → 固定 vec3；方向因点而异（或底面弯，即有点不处于同一平面）→ tangent。
      //默认用 tangent；只有确定是共面高度场且懒得算切线时，再用固定 vec3。
      // positionA.assign(positionLocal.add(vec3(shift, 0, 0)))
      // positionB.assign(positionLocal.add(vec3(0, 0, shift.negate())))

      const wobble=getWobble(positionFromLocal).mul(normalLocalDir)

      //下面仨不要*dt
      //位移大小（getWobble(positionFromLocal)）和time有关，就不用*dt。位移方向是normalLocalDir
      positionFromLocal.addAssign(wobble)
      positionA.addAssign(getWobble(positionA).mul(normalLocalDir))
      positionB.addAssign(getWobble(positionB).mul(normalLocalDir))

      const toA=positionA.sub(positionFromLocal)
      const toB=positionB.sub(positionFromLocal)

      const normalFromLocalDir=toA.cross(toB).normalize()
      vWobbleNormal.assign(normalFromLocalDir)

      return positionFromLocal
    })()

    material.normalNode=Fn(()=>{
      //参数： 局部法线（normalFromLocal）
      return transformNormalToView(vWobbleNormal)
      // return vWobbleNormal
    })()
  }
  createSphere()

  try {
    // await loadModel()
  } catch (error) {
    console.error('[setupGpgpuFlowFieldParticlesPhaseOneTwo]', error)
  }

  const timer = new THREE.Timer()
  timer.connect(document)
  const unsubscribeBeforeRender = options.onBeforeRender(() => {
    timer.update()

  })

  let paneContainer: HTMLDivElement | null = null
  let particlesPane: Pane | null = null
  const createPane = () => {
    paneContainer = document.createElement('div')
    Object.assign(paneContainer.style, {
      position: 'fixed',
      top: '100px',
      right: '8px',
    })
    document.body.appendChild(paneContainer)

    particlesPane = new Pane({ title: 'GPGPU Particles (batch1)', container: paneContainer })
    const folder = particlesPane.addFolder({ title: 'Particles' })
    folder.addBinding(particles.uSize, 'value', {
      label: 'uSize',
      min: 0,
      max: 1,
      step: 0.001,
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

    particles.base.positions?.dispose()
    particles.base.positions = null

    particles.lives?.dispose()
    particles.lives = null

    particles.positions?.dispose()
    particles.positions = null

    if (particles.mesh) {
      ;(particles.mesh.material as THREE.Material)?.dispose()
      particles.mesh = null
    }

    disposeObject3D(root)
    scene.value?.remove(root)

    dracoLoader?.dispose()
    dracoLoader = null

    particlesPane?.dispose()
    particlesPane = null
    paneContainer?.remove()
    paneContainer = null
  }

  return { dispose }
}
