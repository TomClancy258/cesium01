import * as THREE from 'three/webgpu'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import type { ShallowRef } from 'vue'
import { Pane } from 'tweakpane'
import {
  Fn,
  vec4,
  max,
  varying,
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
export async function setupGpgpuFlowFieldParticlesPhaseEnd(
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

  /** 老师 baseGeometry：只取几何数据，不把实体 mesh 留在场景里 */
  const baseGeometry: {
    instance: THREE.BufferGeometry | null
    count: number
  } = {
    instance: null,
    count: 0,
  }

  let modelScene: THREE.Group | THREE.Object3D | null = null

  interface Base {
    positions: THREE.InstancedBufferAttribute | null
  }

  interface Particles {
    mesh: THREE.Sprite | null
    count: number
    /** 当前显示用位置（批次 1 静态；批次 2 会改成 compute 写的缓冲） */
    positions: instancedArray | null
    lives: instancedArray | null
    uSize: THREE.UniformNode<number>
    base: Base
  }

  const particles: Particles = {
    mesh: null,
    count: 0,
    positions: null,
    lives:null,
    uSize: uniform(float(0.07)),
    base: {
      //一般项目不会再为寿命 lives 开一份 base buffer。
      positions: null,
    },
  }

  let ship: THREE.Mesh | null = null
  const loadModel = async (): Promise<void> => {
    const loader = createGltfLoader()
    const gltf = await loader.loadAsync('model/ship/oil-tanker-dilapidation.glb')
    // const gltfs = await loader.loadAsync('model/others/models.glb')
    // const robotGltf = await loader.loadAsync('model/others/robot.glb')

    gltf.scene.name = 'oil-tanker'
    modelScene = gltf.scene
    ship = modelScene.children[0]

    const attributes = ship.geometry.attributes
    const count = attributes.position.count
    const positionArray = attributes.position.array
    const colorArray = attributes.color.array

    createParticles(count, positionArray, colorArray)
  }

  let updateParticlesCompute: ReturnType<ReturnType<typeof Fn>['compute']> | null = null

  /**
   * 批次 1：把 baseGeometry.position（+ 可选 color）打成实例属性，Sprite 画点云
   * 对应老师：Particles geometry + Points（此处 WebGPU 用 Sprite + PointsNodeMaterial）
   */
  const createParticles = (
    count: number,
    positionArray: Float32Array,
    colorArray: Float32Array,
  ) => {
    particles.count = count

    const basePositionArray = new Float32Array(positionArray)
    particles.base.positions = instancedArray(basePositionArray, 'vec3')
    //两边虽然共用同一段 CPU 上的 Float32Array 做初始数据，但 instancedArray 各建一个 buffer。
    //particles.positions.element(i) 改的是 positions 自己那块 GPU storage，不会写到 base.positions。
    particles.positions = instancedArray(basePositionArray, 'vec3')

    const sizeArray = new Float32Array(count)
    const lifeArray = new Float32Array(count)
    for (let i = 0; i < count; i++) {
      sizeArray[i] = Math.random()
      lifeArray[i] = Math.random()
    }
    const sizeAttribute = new THREE.InstancedBufferAttribute(sizeArray, 1)
    const instanceSize = instancedBufferAttribute(sizeAttribute)

    particles.lives=instancedArray(lifeArray,'float')

    const particlesColorArray = new Float32Array(colorArray)
    const particlesColorAttribute = new THREE.InstancedBufferAttribute(particlesColorArray, 4)
    const instanceColor = instancedBufferAttribute(particlesColorAttribute)

    const material = new THREE.PointsNodeMaterial({
      sizeAttenuation: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })

    // material.positionNode=Fn(()=>{
    //   const positionFromLocal=particles.positions.element(instanceIndex).toVar()
    //   //material.positionNode 跑在 顶点着色器。WebGPU 里顶点阶段对 storage 基本是 只读，写入要在 compute 里做。
    //   // const positionFromLocal=particles.positions.element(instanceIndex) //错误，因为只读
    //   const windStrength=float(0.5)
    //   const windFrequency=float(0.2)
    //   //mx_noise_vec3 回的是 vec3，默认大致在 约 [-1, 1]
    //   const wind=mx_noise_vec3(
    //     positionFromLocal.mul(windFrequency).add(time.mul(0.1))
    //   ).mul(windStrength)
    //   return positionFromLocal.addAssign(wind)
    //   //这里无法实现将新坐标写入原数据，所以无法实现流场，写入要在 compute 里做
    // })()

    material.positionNode = Fn(() => {
      return particles.positions.element(instanceIndex)
    })()

    //let life = hash(instanceIndex).add(time)
    // If(life.greaterThan(1), () => {
    //   life.assign(hash(instanceIndex)) // 只改了这一帧的局部变量
    //   live.assign(base)
    // })
    // 下一帧又变成 hash + time。时间一旦超过 1 - hash，以后每帧都会 > 1，位置每帧被拉回 base，粒子等于钉死在船体上。

    //mx_noise_float(instanceIndex) 更不合适。下标取样，它按整数下标平滑变化，相邻顶点的寿命几乎一样，船体会一块一块一起消失

    //mx_noise_float(basePosition)，空间取样，噪声在空间上是连续的，邻近顶点寿命接近，船面会成片一起死、一起重生。寿命更需要互不相关的错开
    // updateParticlesCompute = Fn(() => {
    //   const positionFromLocal = particles.positions.element(instanceIndex)
    //   const basePosition = particles.base.positions.element(instanceIndex)
    //
    //   const life=particles.lives.element(instanceIndex)
    //
    //   const windStrength = float(0.005)
    //   const windFrequency = float(0.2)
    //   //mx_noise_vec3 回的是 vec3，默认大致在 约 [-1, 1]
    //   // const wind = mx_noise_vec3(positionFromLocal.mul(windFrequency).add(time.mul(0.1))).mul(
    //   //   windStrength,
    //   // )
    //
    //   // const flowField = vec3(
    //   //   mx_noise_float(positionFromLocal.mul(windFrequency).add(time.mul(0.1))),
    //   //   mx_noise_float(positionFromLocal.mul(windFrequency).add(1).add(time.mul(0.1))),
    //   //   mx_noise_float(positionFromLocal.mul(windFrequency).add(2).add(time.mul(0.1))),
    //   // ).mul(windStrength)
    //
    //   const flowStrength=mx_noise_float(basePosition)
    //   flowStrength.assign(flowStrength.smoothstep(0,0.7))
    //
    //   const flow=mx_noise_vec3(
    //     positionFromLocal.mul(windFrequency)
    //   ).mul(windStrength)
    //     .mul(flowStrength)
    //
    //   // positionFromLocal.addAssign(wind)
    //   // positionFromLocal.addAssign(flowField)
    //   positionFromLocal.addAssign(flow)
    //
    //   // If(life.greaterThanEqual(1),()=>{})
    //   //life.step(1) 等于 step(life, 1)=step(edge,x)，life变为edge了
    //   // const isGreaterThanEqualOne=life.step(1) //这是错误的
    //   const isGreaterThanEqualOne=step(1,life)
    //   // const dead = step(float(1), life).toVar()
    //   life.assign(
    //     isGreaterThanEqualOne.mix(
    //       // life.add(time.mul(0.001)), //time到后面会变得很大
    //       life.add(deltaTime.mul(0.1)),
    //       life.mod(1)
    //     )
    //   )
    //   positionFromLocal.assign(
    //     isGreaterThanEqualOne.mix(
    //       positionFromLocal,
    //       basePosition
    //     )
    //   )
    //   //死粒子仍然会白算一次噪声，If / Else 可以把那段直接跳过。
    // })().compute(count)
    updateParticlesCompute = Fn(() => {
      const positionFromLocal = particles.positions.element(instanceIndex)
      const basePosition = particles.base.positions.element(instanceIndex)

      const life=particles.lives.element(instanceIndex)
      If(life.greaterThanEqual(1),()=>{
        life.assign(life.mod(1))
        positionFromLocal.assign(basePosition)
      }).Else(()=>{ //去掉 Else 后，死的那一帧变成：位置拉回 base → 立刻再加一段 flow → life 再 +dt，没有显示出base形状
        const dt = min(deltaTime, float(1 / 30)) //写在外面一样性能

        const windStrength = float(0.3)
        const windFrequency = float(0.2)

        const flowStrength=mx_noise_float(basePosition).smoothstep(0,0.7)

        // windFrequency 小 → 同一面积里变化更一致，变化越缓且趋同变换
        // windFrequency 大 → 同一面积里彼此差得更多，变换频率越快
        // const flow=mx_noise_vec3(
        //   positionFromLocal.mul(windFrequency).add(time.mul(0.1))
        // ).mul(windStrength)
        //   .mul(flowStrength)

        //流场方向
        const flowDir=mx_noise_vec3(
          positionFromLocal.mul(windFrequency).add(time.mul(0.1))
        ).normalize()
        const flow=flowDir
          .mul(windStrength)
          .mul(flowStrength)

        // const flow=vec3( //add(1/2/3)的目的是三个噪声分量值都不一样
        //   mx_noise_float(
        //     positionFromLocal.mul(windFrequency).add(1).add(time.mul(0.2))
        //   ),
        //   mx_noise_float(
        //     positionFromLocal.mul(windFrequency).add(2).add(time.mul(0.2))
        //   ),
        //   mx_noise_float(
        //     positionFromLocal.mul(windFrequency).add(3).add(time.mul(0.2))
        //   ),
        // )
        //   .mul(windStrength)
        //   .mul(flowStrength)

        //	       mx_noise_vec3(p)	    三轴 mx_noise_float + 偏移
        // 采样     1 次向量噪声           3 次标量噪声
        // 轴相关    较强                  较弱
        // 成本     更低                   更高
        // 观感     更顺、更整             更乱一点、更像课程 flow field

          // const flow = mx_noise_vec3(
          //   positionFromLocal.mul(windFrequency).add(time.mul(0.1)),
          // )
          //   .normalize()
          //   .mul(windStrength)
          //   .mul(flowStrength)

        //只有flow时，帧率越快，下面执行的越多，粒子位移就越快
        //所以加上deltaTime进行限制，但是如果离屏时间太久，返回该页面时deltaTime会过大，所以加上min限制
        positionFromLocal.addAssign(flow.mul(dt))
        life.addAssign(dt.mul(0.1))
      })
    })().compute(count)

    material.sizeNode = Fn(() => {
      const life=particles.lives.element(instanceIndex)
      const sizeIn=life.smoothstep(0,0.1)
      const sizeOut=life.smoothstep(0.7,1).oneMinus()
      const size=min(sizeIn,sizeOut)
      return size.mul(particles.uSize).mul(instanceSize)
    })()

    material.colorNode = Fn(() => {
      return instanceColor
    })()

    material.opacityNode = Fn(() => {
      const radius = float(0.5)
      const distToCenter = distance(uv(), vec2(0.5))
      const aa = max(fwidth(distToCenter), 0.002)
      return distToCenter.smoothstep(radius.sub(aa), radius.add(aa)).oneMinus()
    })()

    particles.mesh = new THREE.Sprite(material)
    particles.mesh.count = count
    root.add(particles.mesh)
  }

  try {
    await loadModel()
    // createParticles()
  } catch (error) {
    console.error('[setupGpgpuFlowFieldParticlesPhaseOneTwo]', error)
  }

  const timer = new THREE.Timer()
  timer.connect(document)
  const unsubscribeBeforeRender = options.onBeforeRender(() => {
    timer.update()

    if (updateParticlesCompute) {
      options.renderer.value.compute(updateParticlesCompute)
    }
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
    unsubscribeBeforeRender()

    if (modelScene) {
      modelScene.removeFromParent()
      disposeObject3D(modelScene)
      modelScene = null
    }

    baseGeometry.instance?.dispose()
    baseGeometry.instance = null

    particles.positions?.dispose()
    particles.sizes?.dispose()
    particles.colors?.dispose()
    particles.positions = null
    particles.sizes = null
    particles.colors = null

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
