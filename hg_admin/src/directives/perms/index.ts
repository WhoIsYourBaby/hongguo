import { hasPerms } from "@/utils/auth";
import type { Directive, DirectiveBinding } from "vue";

/**
 * ⚠️ **必须用泛型 `Directive<HTMLElement, PermValue>`**，不能只写 `Directive`
 * 再在 `mounted` 上标具体签名 —— 后者会被 `Directive` 自带的
 * `DirectiveBinding<any>` 覆盖，**模板里的类型检查根本看不到**，
 * 于是 `v-perms="CAP.xxx.perms"`（`as const` 出来的只读元组）会报
 * 「readonly 不能赋给 string[]」而你怎么改 `mounted` 都没用。
 *
 * `readonly string[]` 这一支是为了 `utils/capability.ts` 的 `CAP`。
 */
type PermValue = string | Array<string> | readonly string[];

export const perms: Directive<HTMLElement, PermValue> = {
  mounted(el, binding: DirectiveBinding<PermValue>) {
    const { value } = binding;
    if (value) {
      !hasPerms(value) && el.parentNode?.removeChild(el);
    } else {
      throw new Error(
        "[Directive: perms]: need perms! Like v-perms=\"['btn.add','btn.edit']\""
      );
    }
  }
};
