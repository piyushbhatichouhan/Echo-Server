#pragma once

// Copy this file to `include/secrets.h` and fill in your credentials.
// `include/secrets.h` is gitignored so secrets are never committed.
//
// NOTE: Phase 1 (PWR_LED sensing + auto power-on) ALWAYS runs independently
// even if secrets.h is not created or Wi-Fi / MQTT is unreachable.

#define WIFI_SSID "YOUR_WIFI_SSID"
#define WIFI_PASSWORD "YOUR_WIFI_PASSWORD"

// Set to true once you have configured EMQX Cloud Serverless credentials below.
#define MQTT_ENABLED false

// EMQX Cloud Serverless broker settings (MQTTS on port 8883)
#define MQTT_HOST "xxxxxxxx.ala.us-east-1.emqxsl.com"
#define MQTT_PORT 8883
#define MQTT_USER "esp-switch"
#define MQTT_PASS "YOUR_MQTT_PASSWORD"
#define MQTT_CLIENT_ID "echo-pc-switch-01"
#define MQTT_TOPIC_PREFIX "echo/switch"

// TLS verification:
// Recommended: set MQTT_TLS_INSECURE to false and paste your broker's Root CA
// PEM in MQTT_ROOT_CA (e.g. DigiCert / ISRG Root X1 from EMQX Cloud console).
// For quick initial testing you can keep MQTT_TLS_INSECURE true.
#define MQTT_TLS_INSECURE true

static const char MQTT_ROOT_CA[] PROGMEM = R"EOF(
-----BEGIN CERTIFICATE-----
REPLACE_WITH_BROKER_ROOT_CA_PEM_IF_USING_STRICT_TLS
-----END CERTIFICATE-----
)EOF";

// Optional ArduinoOTA wireless upload password on local LAN
#define OTA_ENABLED true
#define OTA_HOSTNAME "echo-pc-switch"
#define OTA_PASSWORD "change-me-ota"

