<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { message } from "@/utils/message";
import { httpErrorMessage } from "@/utils/http-error";
import { createCoinPlan, createVipPlan, type PlanKind } from "@/api/trade";
import {
  EMPTY_PLAN_FORM,
  buildCoinCreatePayload,
  buildVipCreatePayload,
  planFieldOfErrorCode,
  type PlanFormState
} from "../../_shared/plan-form";

/**
 * **新增** VIP 套餐 / 金币档位的弹窗（仅超管，入口由页面用
 * `CAP.tradePlanWrite` 门控）。
 *
 * ## ⚠️ 这里**只有新增**，没有编辑态
 *
 * 本期范围是「新增 + 启停」，**编辑（改价 / 改天数）被明确排除**。
 * 所以本组件没有 `editing` prop、不回填任何行、不 import 任何 update 函数 ——
 * 这是**刻意的**：服务端那两条编辑接口（`PUT /vip-plans/:id`、
 * `PUT /coin-plans/:id`）只需要再写十几行就能接上，正因为「太容易」，
 * 才把边界放在组件契约上（没有 `editing` 就没法编辑）。
 *
 * 下一期做编辑时：加 `editing` prop + 回填 + `buildVipUpdatePayload`
 * （⚠️ VIP 编辑接口**不含 `status`**，别复用启停那条路）。
 *
 * ## 价格输入是「元」，提交才换算成「分」
 *
 * `el-input-number` 加 `:precision="2"`；清空时它 emit 的是 `null`
 * （TS 说是 `number`），所以 `priceRule` 用 `Number.isFinite` 把住，
 * 而不是依赖 `yuanToCents` 兜底 —— 兜底是 `NaN`（会被服务端拒），
 * 但用户看到的是 toast 而不是字段红框，体验差一截。
 */

const props = defineProps<{
  modelValue: boolean;
  /** 当前 tab 的口径。弹窗是模态的，打开期间切不了 tab */
  kind: PlanKind;
}>();

const emit = defineEmits<{
  (e: "update:modelValue", v: boolean): void;
  (e: "saved"): void;
}>();

const formRef = ref();
const submitting = ref(false);
const form = reactive<PlanFormState>({ ...EMPTY_PLAN_FORM });

const visible = computed({
  get: () => props.modelValue,
  set: v => emit("update:modelValue", v)
});

const isVip = computed(() => props.kind === "vip");
const title = computed(() => `新增${isVip.value ? "VIP 套餐" : "金币档位"}`);

/**
 * ⚠️ 每次打开都重置成空表单。
 *
 * `el-dialog` 虽然标了 `destroy-on-close`，但那是销毁**插槽内容**、
 * 不重置这里的 `reactive` 对象（它在 setup 作用域里活到组件卸载）。
 * 不重置的话「建一个 → 取消 → 再建」会带着上一次的输入，很容易误提交。
 */
watch(
  () => props.modelValue,
  open => {
    if (!open) return;
    Object.assign(form, { ...EMPTY_PLAN_FORM });
    formRef.value?.clearValidate?.();
  }
);

/** 价格（元）：必填 + 非负 + 至多两位小数 */
const priceRule = {
  validator: (_rule: unknown, value: unknown, cb: (e?: Error) => void) => {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return cb(new Error("请输入价格"));
    }
    if (value < 0) return cb(new Error("价格不能为负"));
    if (Math.abs(value * 100 - Math.round(value * 100)) > 1e-9) {
      return cb(new Error("价格最多两位小数"));
    }
    cb();
  },
  trigger: "blur"
};

const rules = {
  name: [
    { required: true, message: "请输入名称", trigger: "blur" },
    { min: 1, max: 64, message: "长度需在 1–64 字符之间", trigger: "blur" }
  ],
  days: [
    { required: true, message: "请输入会员天数", trigger: "blur" },
    {
      type: "number" as const,
      min: 1,
      message: "会员天数必须大于 0",
      trigger: "blur"
    }
  ],
  coinAmount: [
    { required: true, message: "请输入到账金币", trigger: "blur" },
    {
      type: "number" as const,
      min: 1,
      message: "到账金币必须大于 0",
      trigger: "blur"
    }
  ],
  bonusCoin: [
    {
      type: "number" as const,
      min: 0,
      message: "赠送金币不能为负",
      trigger: "blur"
    }
  ],
  priceYuan: [priceRule]
};

async function onSubmit() {
  try {
    await formRef.value?.validate();
  } catch {
    return; // 校验失败，字段已飘红
  }

  submitting.value = true;
  try {
    const res = isVip.value
      ? await createVipPlan(buildVipCreatePayload(form))
      : await createCoinPlan(buildCoinCreatePayload(form));

    if (!res?.success) {
      // 业务失败：HTTP 200 + code != 0。文案用服务端的，别自己编
      message(`${res?.message ?? "创建失败"}（${res?.code}）`, {
        type: "error"
      });
      const field = planFieldOfErrorCode(res?.code);
      if (field) formRef.value?.scrollToField?.(field);
      return;
    }

    message("已创建", { type: "success" });
    visible.value = false;
    emit("saved");
  } catch (e) {
    // ⚠️ 框架级失败（400 参数校验 / 429 / 5xx）**不进** res.success 分支。
    //    不接这一条的表现是「点了没反应」（金币数 <= 0 就是 10001 + 400）
    message(httpErrorMessage(e), { type: "error" });
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <el-dialog v-model="visible" :title="title" width="560px" destroy-on-close>
    <el-form ref="formRef" :model="form" :rules="rules" label-width="110px">
      <el-form-item label="名称" prop="name">
        <el-input
          v-model="form.name"
          maxlength="64"
          show-word-limit
          :placeholder="isVip ? '如：会员月卡' : '如：100 金币'"
        />
      </el-form-item>

      <!-- ── VIP 专属 ── -->
      <el-form-item v-if="isVip" label="会员天数" prop="days">
        <el-input-number v-model="form.days" :min="1" :max="3650" />
        <span class="ml-2 text-xs text-gray-400">
          下单时按这个天数算会员到期时间
        </span>
      </el-form-item>

      <!-- ── 金币专属 ── -->
      <template v-else>
        <el-form-item label="到账金币" prop="coinAmount">
          <el-input-number v-model="form.coinAmount" :min="1" />
          <span class="ml-2 text-xs text-gray-400">
            这里填的是<b>金币个数</b>，不是钱
          </span>
        </el-form-item>
        <el-form-item label="赠送金币" prop="bonusCoin">
          <el-input-number v-model="form.bonusCoin" :min="0" />
          <span class="ml-2 text-xs text-gray-400">0 = 无赠送</span>
        </el-form-item>
      </template>

      <el-form-item label="价格（元）" prop="priceYuan">
        <el-input-number
          v-model="form.priceYuan"
          :min="0"
          :precision="2"
          :step="1"
        />
        <span class="ml-2 text-xs text-gray-400">
          提交时换算成「分」存库；0 = 免费档位
        </span>
      </el-form-item>

      <el-form-item label="展示排序" prop="sort">
        <el-input-number v-model="form.sort" :min="-9999" :max="9999" />
        <span class="ml-2 text-xs text-gray-400">数字小的排在前面</span>
      </el-form-item>

      <el-form-item label="初始状态" prop="status">
        <el-radio-group v-model="form.status">
          <el-radio value="ENABLED">启用</el-radio>
          <el-radio value="DISABLED">停用</el-radio>
        </el-radio-group>
        <div class="mt-1 text-xs text-gray-400">
          选「停用」= 先建好但 C 端看不到，确认无误后在列表里启用
        </div>
      </el-form-item>
    </el-form>

    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="primary" :loading="submitting" @click="onSubmit">
        确定
      </el-button>
    </template>
  </el-dialog>
</template>
