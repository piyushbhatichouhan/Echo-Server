#pragma once

#include <Arduino.h>

#if __has_include("secrets.h")
#include "secrets.h"
#endif

#ifndef WIFI_SSID
#define WIFI_SSID ""
#endif
#ifndef WIFI_PASSWORD
#define WIFI_PASSWORD ""
#endif
#ifndef MQTT_ENABLED
#define MQTT_ENABLED false
#endif
#ifndef MQTT_HOST
#define MQTT_HOST ""
#endif
#ifndef MQTT_PORT
#define MQTT_PORT 8883
#endif
#ifndef MQTT_USER
#define MQTT_USER ""
#endif
#ifndef MQTT_PASS
#define MQTT_PASS ""
#endif
#ifndef MQTT_CLIENT_ID
#define MQTT_CLIENT_ID "echo-pc-switch-01"
#endif
#ifndef MQTT_TOPIC_PREFIX
#define MQTT_TOPIC_PREFIX "echo/switch"
#endif
#ifndef MQTT_TLS_INSECURE
#define MQTT_TLS_INSECURE true
#endif
#ifndef OTA_ENABLED
#define OTA_ENABLED false
#endif
#ifndef OTA_HOSTNAME
#define OTA_HOSTNAME "echo-pc-switch"
#endif
#ifndef OTA_PASSWORD
#define OTA_PASSWORD ""
#endif

// ============================================================================
// Hardware Pin Definitions (NodeMCU v2 / v3 - ESP-12E)
// ============================================================================
constexpr uint8_t PIN_RELAY = D1;         // GPIO5 (glitch-free on boot)
constexpr uint8_t PIN_POWER_SENSE = A0;   // 0-3.3V ADC input via 10k+10k divider
constexpr uint8_t PIN_STATUS_LED = LED_BUILTIN;
constexpr bool STATUS_LED_ACTIVE_LOW = true;

// ============================================================================
// Relay Driver Configuration (BC547 NPN Low-Side Driver)
// ============================================================================
constexpr bool RELAY_ACTIVE_HIGH = true;

// ============================================================================
// Power Sense ADC Calibration (PWR_LED+ via 10k + 10k Voltage Divider)
// ============================================================================
constexpr float ADC_VREF = 3.3f;
constexpr uint16_t ADC_MAX_COUNTS = 1023;
constexpr float EXTERNAL_DIVIDER_RATIO = 2.0f;

constexpr uint16_t ADC_ON_THRESHOLD = 220;
constexpr uint16_t ADC_OFF_THRESHOLD = 100;

constexpr uint8_t ADC_SAMPLE_COUNT = 16;
constexpr uint16_t ADC_SAMPLE_INTERVAL_MS = 5;

// ============================================================================
// Smart Power-On & Recovery Timings (Milliseconds)
// ============================================================================
constexpr uint32_t BOOT_STABILIZE_MS = 5000UL;
constexpr uint32_t OFF_CONFIRM_MS = 5000UL;
constexpr uint32_t ON_CONFIRM_MS = 1500UL;
constexpr uint32_t POWER_PULSE_MS = 500UL;
constexpr uint32_t FORCE_OFF_HOLD_MS = 5500UL;
constexpr uint32_t MANUAL_SHUTDOWN_WINDOW_MS = 60000UL;
constexpr uint32_t WAIT_FOR_BOOT_MS = 12000UL;
constexpr uint32_t RETRY_COOLDOWN_MS = 15000UL;
constexpr uint8_t MAX_BOOT_ATTEMPTS = 3;
constexpr uint32_t LOCKOUT_AUTO_RETRY_MS = 600000UL;
constexpr uint32_t STABLE_RUN_RESET_MS = 30000UL;
constexpr uint32_t TELEMETRY_INTERVAL_MS = 3000UL;

// ============================================================================
// Non-Blocking Network / MQTT Timings (Milliseconds)
// ============================================================================
constexpr uint32_t WIFI_RETRY_INTERVAL_MS = 30000UL;
constexpr uint32_t MQTT_RECONNECT_INTERVAL_MS = 15000UL;
constexpr uint32_t MQTT_STATUS_INTERVAL_MS = 30000UL;
