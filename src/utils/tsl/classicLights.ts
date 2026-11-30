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
    .add(specular.mul(color,intensity))
})

export const getPointLight=Fn((
  [color=vec3(0,0,0),position=vec3(1,1,1),
    intensity=float(0.2),decay=float(1)])=>{
  const pointLightVector=position.sub(positionWorld)
  const pointLightDir=pointLightVector.normalize()
  const normalDir=normalWorld.normalize()
  const shading=pointLightDir.dot(normalDir).max(0)

  const reflection=pointLightDir.negate().reflect(normalDir)
  const viewDirection=positionWorld.sub(cameraPosition).normalize()
  const specular=reflection.dot(viewDirection).negate().max(0)
  specular.assign(specular.pow(20))

  const pointLightDist=pointLightVector.length().mul(decay).oneMinus().max(0)

  return color.mul(shading,intensity,pointLightDist)
    .add(specular.mul(color,intensity,pointLightDist))
})
