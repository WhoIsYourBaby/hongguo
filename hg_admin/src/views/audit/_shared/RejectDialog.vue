<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { REJECT_TEMPLATES } from "./review";

/**
 * 驳回理由对话框。
 *
 * ## ⚠️ 为什么不用 `ElMessageBox.prompt`
 *
 * 文档 6.5 要求给审核员**预置理由模板**，而 `prompt` 只能给一个
 * `inputPlaceholder` —— 那是「提示」，不是「可点的模板」。审核员仍然要
 * 自己打字，结果就是「内容不合格」这种无效理由，创作者反复提交、
 * 队列被淹没。
 *
 * 这里把模板做成**可点的 chip**：点一下填进输入框，再按需补充细节。
 * 仍然能自由输入 —— 模板是起手式，不是唯一出路。
 *
 * ## ⚠️ 理由会**直接展示给创作者**
 *
 * 所以文案要指导性（「第 3 分钟画面有水印」而不是「内容不合格」）。
 * 这句话必须写在输入框旁边，否则审核员不知道写给谁看。
 */

const props = defineProps<{
  modelValue: boolean;
  /** 本次要驳回多少集 —— 写进标题，让审核员确认范围 */
  count: number;
}>();
const emit = defineEmits<{
  "update:modelValue": [boolean];
  confirm: [string];
}>();

const remark = ref("");

// 每次打开都清空 —— 上次的理由留着会让审核员误提交
watch(
  () => props.modelValue,
  v => {
    if (v) remark.value = "";
  }
);

const visible = computed({
  get: () => props.modelValue,
  set: v => emit("update:modelValue", v)
});

/**
 * 模板是**起手式**：点一下追加，已有内容时换行拼接而不是覆盖。
 *
 * ⚠️ **拼接后必须截断。** `el-input` 的 `maxlength` 只拦键入与粘贴，
 * **拦不住程序性赋值** —— 先手打 250 字再点两个模板，就会超过服务端
 * `ReviewDto.remark` 的 `@MaxLength(255)`，拿到的是通用的 `10001`
 * （HTTP 400）而不是可读的 `20501`。
 */
const REMARK_MAX = 255;

function applyTemplate(t: string) {
  const cur = remark.value.trim();
  if (!cur) {
    remark.value = t.slice(0, REMARK_MAX);
    return;
  }
  // 留出换行符的位置
  const budget = REMARK_MAX - cur.length - 1;
  if (budget <= 0) return; // 已经满了，点了也不动
  remark.value = `${cur}\n${t.slice(0, budget)}`;
}

function confirm() {
  if (!remark.value.trim()) return;
  emit("confirm", remark.value.trim());
  visible.value = false;
}
</script>

<template>
  <el-dialog v-model="visible" :title="`驳回 ${count} 集`" width="560px">
    <el-form label-position="top">
      <el-form-item label="驳回理由">
        <template #label>
          <span>驳回理由</span>
          <!-- ⚠️ 「写给谁看」必须说清楚 —— 理由不清晰会导致创作者反复提交 -->
          <span class="ml-2 text-xs text-gray-400">
            这段文字会直接展示给创作者，请写得能指导他改对
          </span>
        </template>
        <el-input
          v-model="remark"
          type="textarea"
          :rows="4"
          maxlength="255"
          show-word-limit
          placeholder="例如：第 3 分钟画面右上角有平台水印"
        />
      </el-form-item>

      <el-form-item label="常用理由（点击填入，可继续编辑）">
        <div class="flex flex-wrap gap-2">
          <el-tag
            v-for="t in REJECT_TEMPLATES"
            :key="t"
            class="cursor-pointer"
            type="info"
            @click="applyTemplate(t)"
          >
            {{ t }}
          </el-tag>
        </div>
      </el-form-item>
    </el-form>

    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="danger" :disabled="!remark.trim()" @click="confirm">
        确认驳回
      </el-button>
    </template>
  </el-dialog>
</template>
