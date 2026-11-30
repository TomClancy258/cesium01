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

export const createRagingSeaElevation = (options) =>{
  return Fn(([positionFromLocal])=>{
    const elevation=float(0)
    const elevationX = sin(
      positionFromLocal.x
        .mul(options.biggestWave.uFrequency.x)
        .add(time.mul(options.biggestWave.uSpeed)),
    )

    const elevationZ = sin(
      positionFromLocal.z
        .mul(options.biggestWave.uFrequency.y)
        .add(time.mul(options.biggestWave.uSpeed)),
    )

    elevation.assign(elevationX.mul(elevationZ).mul(options.biggestWave.uStrength))

    //mx_noise_float 大致在 [-1, 1]（和 Perlin 一类）
    //mx_noise_float 都能接：float / vec2 / vec3（1D / 2D / 3D 噪声）。
    //x 不动，噪声场沿 z 滑动。 可以，等于浪往一个方向走；想斜向漂就写成 vec2(time.mul(a), time.mul(b))。
    Loop(
      {
        start: float(1), //别在算高度的公式里混用两套类型。
        end: options.smallWave.iterations,
        type: 'float',
        condition: '<=',
        name: 'iX',
      },
      ({ iX }) => {
        elevation.subAssign(
          abs(
            mx_noise_float(
              vec3(
                positionFromLocal.xz.mul(options.smallWave.uFrequency, iX),
                time.mul(options.smallWave.uSpeed),
              ),
            )
              .mul(options.smallWave.uStrength)
              .div(iX),
          ),
        )
      },
    )
    return elevation
  })
}
