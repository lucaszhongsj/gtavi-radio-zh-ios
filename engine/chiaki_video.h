// chiaki_video.h — 视频/手柄的 C 桥接（iOS）
#ifndef GS_CHIAKI_VIDEO_H
#define GS_CHIAKI_VIDEO_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/// 编码帧回调：data 为 Annex-B 码流（IDR 帧含 SPS/PPS）
typedef void (*gs_video_cb_t)(const uint8_t *data, size_t size,
                              int32_t frames_lost, int recovered, void *user);

void gs_chiaki_set_video_cb(gs_video_cb_t cb, void *user);

/// 解码后的 PCM（单声道 float，48k），供 App 播放
typedef void (*gs_pcm_cb_t)(const float *pcm, size_t frames, int sample_rate, void *user);
void gs_chiaki_set_pcm_cb(gs_pcm_cb_t cb, void *user);

/// 连接时是否启用视频（0 = 仅音频，1 = 音频+视频）
void gs_chiaki_set_video_enabled(int enabled);

/// 视频码率（kbps，0 = 用预设默认）
void gs_chiaki_set_bitrate(int kbps);

/// 0=H264 1=H265 2=H265_HDR
void gs_chiaki_set_codec(int codec);

/// 向主机请求一个关键帧（丢帧后恢复画面）
void gs_chiaki_request_idr(void);

/// 唤醒待机中的 PS5（regist_key 十六进制，ps5=1）
int gs_chiaki_wakeup(const char *host, const char *regist_key_hex, int ps5);

/// 发送手柄状态（x/y 取 -32768..32767）
void gs_chiaki_send_controller(uint32_t buttons,
                               int16_t left_x, int16_t left_y,
                               int16_t right_x, int16_t right_y,
                               uint8_t l2, uint8_t r2);

#ifdef __cplusplus
}
#endif

#endif
