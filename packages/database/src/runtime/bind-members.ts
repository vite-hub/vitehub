interface CompiledMember {
  enumerable: boolean
  get?: () => unknown
  key: PropertyKey
  set?: (value: unknown) => void
  value?: Function
}

const prototypeMembersCache = new WeakMap<object, readonly CompiledMember[]>()

function getPrototypeMembers<TProto extends object>(proto: TProto | null): readonly CompiledMember[] {
  if (!proto || proto === Object.prototype || proto === Function.prototype) return []
  const cached = prototypeMembersCache.get(proto)
  if (cached) return cached
  const seen = new Set<PropertyKey>(["constructor"])
  const members: CompiledMember[] = []
  for (let current: object | null = proto; current && current !== Object.prototype && current !== Function.prototype; current = Object.getPrototypeOf(current)) {
    for (const key of Reflect.ownKeys(current)) {
      if (seen.has(key)) continue
      seen.add(key)
      const descriptor = Object.getOwnPropertyDescriptor(current, key)
      if (!descriptor) continue
      if (typeof descriptor.get === "function" || typeof descriptor.set === "function") {
        members.push({ enumerable: Boolean(descriptor.enumerable), get: descriptor.get, key, set: descriptor.set })
      }
      else if (typeof descriptor.value === "function") {
        members.push({ enumerable: Boolean(descriptor.enumerable), key, value: descriptor.value })
      }
    }
  }
  prototypeMembersCache.set(proto, members)
  return members
}

/** Binds methods and accessors from `target` and its prototype chain onto `wrapper` using cached prototype metadata. */
export function bindTargetMembers<TClient extends object, TWrapper extends object>(target: TClient, wrapper: TWrapper): void {
  const seen = new Set<PropertyKey>(Reflect.ownKeys(wrapper))
  seen.add("constructor")
  for (const key of Reflect.ownKeys(target)) {
    if (seen.has(key)) continue
    seen.add(key)
    const descriptor = Object.getOwnPropertyDescriptor(target, key)
    if (!descriptor) continue
    if (typeof descriptor.get === "function" || typeof descriptor.set === "function") {
      Object.defineProperty(wrapper, key, {
        configurable: true,
        enumerable: descriptor.enumerable,
        ...(descriptor.get ? { get: () => descriptor.get!.call(target) } : {}),
        ...(descriptor.set ? { set: value => descriptor.set!.call(target, value) } : {}),
      })
    }
    else if (typeof descriptor.value === "function") {
      Reflect.set(wrapper, key, descriptor.value.bind(target))
    }
  }
  for (const member of getPrototypeMembers(Object.getPrototypeOf(target))) {
    if (seen.has(member.key)) continue
    seen.add(member.key)
    if (member.get || member.set) {
      Object.defineProperty(wrapper, member.key, {
        configurable: true,
        enumerable: member.enumerable,
        ...(member.get ? { get: () => member.get!.call(target) } : {}),
        ...(member.set ? { set: value => member.set!.call(target, value) } : {}),
      })
    }
    else if (member.value) {
      Reflect.set(wrapper, member.key, member.value.bind(target))
    }
  }
}
