import {
  materialEmissive,
  pass,
  cross,
  normalWorld,
  addAssign,
  uv,
  int,
  positionViewDirection,
  lessThanEqual,
  select,
  mx_noise_float,
  mx_noise_vec3,
  varying,
  cameraPosition,
  remap,
  add,
  pow,
  color,
  dot,
  toVar,
  float,
  subAssign,
  Fn,
  Loop,
  max,
  mix,
  mul,
  div,
  normalView,
  objectPosition,
  positionWorld,
  texture,
  time,
  TWO_PI,
  PI,
  uniform,
  uniformArray,
  vec2,
  vec3,
  vec4,
  fwidth,
  smoothstep,
  sin,
  length,
  clamp,
  abs,
  sub,
  assign,
  distance,
  positionLocal,
} from 'three/tsl'

export const getAmbientLight=Fn(([color=vec3(0,0,0),intensity=float(1)])=>{
  return color.mul(intensity)
})

export const getDirectionalLight=Fn((
  [color=vec3(0,0,0),position=vec3(1,1,1),
    intensity=float(0.2),targetPosition=vec3(0,0,0)])=>{
  const directionLightDir=position.sub(targetPosition).normalize()
  const normalDir=normalWorld.normalize()
  const shading=directionLightDir.dot(normalDir).max(0)

  const reflection=directionLightDir.negate().reflect(normalDir)
  const viewDirection=positionWorld.sub(cameraPosition).normalize()
  const specular=reflection.dot(viewDirection).negate().max(0)
  specular.assign(specular.pow(20))

  return color.mul(shading).mul(intensity)
    .add(color.mul(intensity,specular))
})

export const getPointLight=Fn((
  [color=vec3(0,0,0),position=vec3(1,1,1),
    intensity=float(0.2),decay=float(1)])=>{
  const pointLightVector=position.sub(positionWorld)
  const pointLightDir=pointLightVector.normalize()
  const normalDir=normalWorld.normalize()
  //shading 漫反射，从最近点到四周由1到0
  const shading=pointLightDir.dot(normalDir).max(0)

  const reflection=pointLightDir.negate().reflect(normalDir)
  const viewDirection=positionWorld.sub(cameraPosition).normalize()
  const specular=reflection.dot(viewDirection).negate().max(0)
  specular.assign(specular.pow(20))

  const pointLightDist=pointLightVector.length().mul(decay).oneMinus().max(0)

  //最终色 ≈ 基色 × (环境光 + 漫反射(diffuse))  +  高光
  return color.mul(shading,intensity,pointLightDist)
    .add(color.mul(specular,intensity,pointLightDist)) //这个是高光
})

//	                        中文	                怎么算
// 漫反射 diffuse             Rough 表面把光打散     N · L（shading），不用 reflect()
// 镜面反射 specular/reflect   光滑面像镜子一样反光      reflect(-L, N)，再和视线做 dot → 你的高光
