#include "mqtt_bridge.h"
#include "config.h"

#include <ArduinoJson.h>
#include <ArduinoOTA.h>
#include <ESP8266WiFi.h>
#include <PubSubClient.h>
#include <WiFiClientSecure.h>

namespace {

WiFiClientSecure tlsClient;
PubSubClient mqttClient(tlsClient);
CommandHandler commandHandler = nullptr;

String topicAvailability;
String topicStatus;
String topicEvent;
String topicCommand;

uint32_t lastWifiCheckMs = 0;
uint32_t lastMqttAttemptMs = 0;
uint32_t lastStatusPublishMs = 0;
bool otaInitialized = false;
bool wifiStarted = false;

bool hasWifiConfig() {
  return strlen(WIFI_SSID) > 0 && strcmp(WIFI_SSID, "YOUR_WIFI_SSID") != 0;
}

bool hasMqttConfig() {
  return MQTT_ENABLED && hasWifiConfig() && strlen(MQTT_HOST) > 0 &&
         strcmp(MQTT_HOST, "xxxxxxxx.ala.us-east-1.emqxsl.com") != 0;
}

void initOtaIfNeeded() {
  if (!OTA_ENABLED || otaInitialized || WiFi.status() != WL_CONNECTED) {
    return;
  }
  ArduinoOTA.setHostname(OTA_HOSTNAME);
  if (strlen(OTA_PASSWORD) > 0 && strcmp(OTA_PASSWORD, "change-me-ota") != 0) {
    ArduinoOTA.setPassword(OTA_PASSWORD);
  }
  ArduinoOTA.onError([](ota_error_t error) {
    Serial.printf("[OTA] Error[%u]\n", static_cast<unsigned>(error));
  });
  ArduinoOTA.begin();
  otaInitialized = true;
  Serial.printf("[OTA] Ready at %s (%s)\n", OTA_HOSTNAME, WiFi.localIP().toString().c_str());
}

void onMqttMessage(char* topic, byte* payload, unsigned int length) {
  if (!commandHandler || String(topic) != topicCommand) {
    return;
  }

  JsonDocument doc;
  const DeserializationError err = deserializeJson(doc, payload, length);
  if (err) {
    Serial.printf("[MQTT] Invalid JSON command: %s\n", err.c_str());
    return;
  }

  const char* cmdStr = doc["cmd"] | "";
  RemoteCommand cmd{RemoteCommandType::NONE, false};

  if (strcmp(cmdStr, "POWER_ON") == 0) {
    cmd.type = RemoteCommandType::POWER_ON;
  } else if (strcmp(cmdStr, "GRACEFUL_OFF") == 0) {
    cmd.type = RemoteCommandType::GRACEFUL_OFF;
  } else if (strcmp(cmdStr, "FORCE_OFF") == 0) {
    cmd.type = RemoteCommandType::FORCE_OFF;
  } else if (strcmp(cmdStr, "SET_AUTO_RECOVERY") == 0) {
    cmd.type = RemoteCommandType::SET_AUTO_RECOVERY;
    cmd.boolValue = doc["value"] | true;
  } else if (strcmp(cmdStr, "CLEAR_LOCKOUT") == 0) {
    cmd.type = RemoteCommandType::CLEAR_LOCKOUT;
  } else if (strcmp(cmdStr, "REQUEST_STATUS") == 0) {
    cmd.type = RemoteCommandType::REQUEST_STATUS;
  } else {
    Serial.printf("[MQTT] Unknown command: %s\n", cmdStr);
    return;
  }

  commandHandler(cmd);
}

void ensureWifi() {
  if (!hasWifiConfig()) {
    return;
  }
  const uint32_t now = millis();
  if (!wifiStarted) {
    WiFi.mode(WIFI_STA);
    WiFi.setAutoReconnect(true);
    WiFi.persistent(false);
    WiFi.hostname(OTA_HOSTNAME);
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
    wifiStarted = true;
    lastWifiCheckMs = now;
    Serial.printf("[WIFI] Connecting asynchronously to %s\n", WIFI_SSID);
    return;
  }

  if (WiFi.status() == WL_CONNECTED) {
    initOtaIfNeeded();
    return;
  }

  if ((now - lastWifiCheckMs) >= WIFI_RETRY_INTERVAL_MS) {
    lastWifiCheckMs = now;
    Serial.println("[WIFI] Still disconnected; Phase 1 monitoring unaffected. Retrying...");
    WiFi.disconnect();
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  }
}

void tryConnectMqtt(const StatusSnapshot& snapshot) {
  if (!hasMqttConfig() || WiFi.status() != WL_CONNECTED || mqttClient.connected()) {
    return;
  }

  const uint32_t now = millis();
  if ((now - lastMqttAttemptMs) < MQTT_RECONNECT_INTERVAL_MS) {
    return;
  }
  lastMqttAttemptMs = now;

  Serial.printf("[MQTT] Connecting to %s:%u...\n", MQTT_HOST, MQTT_PORT);

  const bool ok = mqttClient.connect(
      MQTT_CLIENT_ID,
      MQTT_USER,
      MQTT_PASS,
      topicAvailability.c_str(),
      1,
      true,
      "offline");

  if (!ok) {
    Serial.printf("[MQTT] Connect failed rc=%d; continuing offline.\n", mqttClient.state());
    return;
  }

  Serial.println("[MQTT] Connected.");
  mqttClient.publish(topicAvailability.c_str(), "online", true);
  mqttClient.subscribe(topicCommand.c_str(), 1);
  mqttBridgePublishStatus(snapshot);
}

}  // namespace

void mqttBridgeInit(CommandHandler handler) {
  commandHandler = handler;

  const String prefix(MQTT_TOPIC_PREFIX);
  topicAvailability = prefix + "/availability";
  topicStatus = prefix + "/status";
  topicEvent = prefix + "/event";
  topicCommand = prefix + "/command";

  // Keep BearSSL memory footprint small so ESP8266 never runs out of heap.
  tlsClient.setBufferSizes(1024, 1024);
  if (MQTT_TLS_INSECURE) {
    tlsClient.setInsecure();
  } else {
    tlsClient.setTrustAnchors(new BearSSL::X509List(MQTT_ROOT_CA));
  }

  mqttClient.setServer(MQTT_HOST, MQTT_PORT);
  mqttClient.setBufferSize(512);
  mqttClient.setKeepAlive(30);
  mqttClient.setSocketTimeout(5);
  mqttClient.setCallback(onMqttMessage);

  ensureWifi();
}

void mqttBridgeUpdate(bool allowBlockingReconnect, const StatusSnapshot& snapshot) {
  ensureWifi();

  if (OTA_ENABLED && otaInitialized && WiFi.status() == WL_CONNECTED) {
    ArduinoOTA.handle();
  }

  if (!hasMqttConfig() || WiFi.status() != WL_CONNECTED) {
    return;
  }

  if (!mqttClient.connected()) {
    if (allowBlockingReconnect) {
      tryConnectMqtt(snapshot);
    }
    return;
  }

  mqttClient.loop();

  const uint32_t now = millis();
  if ((now - lastStatusPublishMs) >= MQTT_STATUS_INTERVAL_MS) {
    mqttBridgePublishStatus(snapshot);
  }
}

void mqttBridgePublishStatus(const StatusSnapshot& snapshot) {
  if (!mqttClient.connected()) {
    return;
  }

  JsonDocument doc;
  doc["power"] = powerStateToString(snapshot.reading.state);
  doc["fsm"] = snapshot.fsmState;
  doc["autoRecovery"] = snapshot.autoRecovery;
  doc["manualOffHold"] = snapshot.manualOffHold;
  doc["adc"] = snapshot.reading.rawAdc;
  doc["pinV"] = roundf(snapshot.reading.pinVoltage * 100.0f) / 100.0f;
  doc["srcV"] = roundf(snapshot.reading.sourceVoltage * 100.0f) / 100.0f;
  doc["rssi"] = WiFi.status() == WL_CONNECTED ? WiFi.RSSI() : 0;
  doc["attempts"] = snapshot.bootAttempts;
  doc["uptimeSec"] = millis() / 1000UL;

  char buffer[384];
  const size_t len = serializeJson(doc, buffer, sizeof(buffer));
  if (len > 0) {
    mqttClient.publish(topicStatus.c_str(), buffer, true);
    lastStatusPublishMs = millis();
  }
}

void mqttBridgePublishEvent(const char* eventName,
                            const StatusSnapshot& snapshot,
                            const char* details) {
  if (!mqttClient.connected()) {
    return;
  }

  JsonDocument doc;
  doc["event"] = eventName;
  doc["power"] = powerStateToString(snapshot.reading.state);
  doc["fsm"] = snapshot.fsmState;
  doc["autoRecovery"] = snapshot.autoRecovery;
  doc["manualOffHold"] = snapshot.manualOffHold;
  doc["adc"] = snapshot.reading.rawAdc;
  doc["srcV"] = roundf(snapshot.reading.sourceVoltage * 100.0f) / 100.0f;
  doc["attempts"] = snapshot.bootAttempts;
  doc["uptimeSec"] = millis() / 1000UL;
  if (details != nullptr && strlen(details) > 0) {
    doc["details"] = details;
  }

  char buffer[384];
  const size_t len = serializeJson(doc, buffer, sizeof(buffer));
  if (len > 0) {
    mqttClient.publish(topicEvent.c_str(), buffer, false);
  }
}

bool mqttBridgeIsConnected() {
  return mqttClient.connected();
}

bool mqttBridgeIsWifiConnected() {
  return WiFi.status() == WL_CONNECTED;
}

