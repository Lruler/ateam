import type { avatarMaker as en } from "../en/avatar-maker";
import type { Translation } from "../../translate";

export const avatarMaker: Translation<typeof en> = {
  couldntLoadTheAvatar: "无法读取头像设计，请重新打开。",
  couldntSaveTheAvatar: "无法保存头像，请重试。",
  makeAnAvatar: "制作头像",
  random: "随机",
  reset: "重置",
  character: "Q 版角色",
  randomCharacter: "随机角色",
  saving: "正在保存…",
  useAvatar: "使用头像",
  uploadPhoto: "上传照片",
  avatarPreview: "头像预览",
  customize: "自定义",
  defaultAvatarFor: "{name} 的默认头像",
};
