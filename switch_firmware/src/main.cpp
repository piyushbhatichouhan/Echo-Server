#include <Arduino.h>
#include "config.h"
#include "mqtt_bridge.h"
#include "power_sense.h"
#include "relay_control.h"
#include "state_store.h"

namespace {

enum class ControllerState : uint8_t {
  STABILIZE_WAIT = 0,
  PC_RUNNING,
  OFF_DEBOUNCE,
  PRESSING_POWER_BTN,
  WAIT_FOR_BOOT,
  RETRY_COOLDOWN,
  PC_OFF_STANDBY,
  PRESSING_SHUTDOWN_BTN,
  LOCKOUT,
  PAUSED
};

ControllerState state = ControllerState::STABILIZE_WAIT;
uint32_t stateEnteredMs = 0;
uint32_t onConfirmedSinceMs = 0;
bool trackingOnConfirm = false;
uint32_t shutdownPendingUntilMs = 0;
uint32_t lastTelemetryMs = 0;
uint8_t bootAttempts = 0;
bool bootEventSent = false;

const char* stateToString(ControllerState s) {
  switch (s) {
    case ControllerState::STABILIZE_WAIT:
      return "STABILIZE_WAIT";
    case ControllerState::PC_RUNNING:
      return "PC_RUNNING";
    case ControllerState::OFF_DEBOUNCE:
      return "OFF_DEBOUNCE";
    case ControllerState::PRESSING_POWER_BTN:
      return "PRESSING_POWER_BTN";
    case ControllerState::WAIT_FOR_BOOT:
      return "WAIT_FOR_BOOT";
    case ControllerState::RETRY_COOLDOWN:
      return "RETRY_COOLDOWN";
    case ControllerState::PC_OFF_STANDBY:
      return "PC_OFF_STANDBY";
    case ControllerState::PRESSING_SHUTDOWN_BTN:
      return "PRESSING_SHUTDOWN_BTN";
    case ControllerState::LOCKOUT:
      return "LOCKOUT";
    case ControllerState::PAUSED:
      return "PAUSED";
    default:
      return "UNKNOWN";
  }
}

StatusSnapshot buildSnapshot(const PowerReading& reading) {
  const PersistedConfig cfg = stateStoreGet();
  return StatusSnapshot{
      reading,
      stateToString(state),
      cfg.autoRecovery,
      cfg.manualOffHold,
      bootAttempts,
  };
}

void setState(ControllerState next, const PowerReading& reading) {
  if (state == next) {
    return;
  }
  Serial.printf("[STATE] %s -> %s (attempts=%u)\n",
                stateToString(state),
                stateToString(next),
                bootAttempts);
  state = next;
  stateEnteredMs = millis();
  trackingOnConfirm = false;
  mqttBridgePublishStatus(buildSnapshot(reading));
}

void setStatusLed(bool on) {
  const uint8_t level = (on == STATUS_LED_ACTIVE_LOW) ? LOW : HIGH;
  digitalWrite(PIN_STATUS_LED, level);
}

void updateStatusLed() {
  const uint32_t now = millis();
  switch (state) {
    case ControllerState::PC_RUNNING:
      setStatusLed((now % 4000UL) < 80UL);
      break;
    case ControllerState::STABILIZE_WAIT:
    case ControllerState::WAIT_FOR_BOOT:
    case ControllerState::OFF_DEBOUNCE:
      setStatusLed((now % 500UL) < 250UL);
      break;
    case ControllerState::PRESSING_POWER_BTN:
    case ControllerState::PRESSING_SHUTDOWN_BTN:
      setStatusLed(true);
      break;
    case ControllerState::RETRY_COOLDOWN:
    case ControllerState::PC_OFF_STANDBY:
      setStatusLed((now % 2500UL) < 200UL);
      break;
    case ControllerState::LOCKOUT:
      setStatusLed(((now % 1500UL) < 150UL) ||
                   ((now % 1500UL) >= 300UL && (now % 1500UL) < 450UL));
      break;
    case ControllerState::PAUSED:
      setStatusLed((now % 3000UL) < 1500UL);
      break;
  }
}

void printTelemetry(const PowerReading& reading) {
  const PersistedConfig cfg = stateStoreGet();
  Serial.printf(
      "[SENSE] state=%s pwr=%s adc=%u pin=%.2fV src=%.2fV auto=%d hold=%d wifi=%d mqtt=%d\n",
      stateToString(state),
      powerStateToString(reading.state),
      reading.rawAdc,
      reading.pinVoltage,
      reading.sourceVoltage,
      cfg.autoRecovery ? 1 : 0,
      cfg.manualOffHold ? 1 : 0,
      mqttBridgeIsWifiConnected() ? 1 : 0,
      mqttBridgeIsConnected() ? 1 : 0);
}

bool checkConfirmedOn(const PowerReading& reading) {
  if (reading.state != PowerState::ON) {
    trackingOnConfirm = false;
    return false;
  }
  if (!trackingOnConfirm) {
    trackingOnConfirm = true;
    onConfirmedSinceMs = millis();
  }
  return (millis() - onConfirmedSinceMs) >= ON_CONFIRM_MS;
}

bool isShutdownPending() {
  return shutdownPendingUntilMs != 0 &&
         static_cast<int32_t>(millis() - shutdownPendingUntilMs) <= 0;
}

void handleRemoteCommand(const RemoteCommand& cmd) {
  const PowerReading reading = powerSenseCurrent();

  switch (cmd.type) {
    case RemoteCommandType::POWER_ON: {
      if (reading.state == PowerState::ON) {
        Serial.println("[CMD-MQTT] POWER_ON ignored; PC is already ON.");
        mqttBridgePublishEvent("CMD_IGNORED", buildSnapshot(reading), "PC already ON");
        return;
      }
      if (relayIsActive()) {
        return;
      }
      stateStoreSetManualOffHold(false);
      shutdownPendingUntilMs = 0;
      bootAttempts = 1;
      Serial.println("[CMD-MQTT] POWER_ON executing.");
      relayStartPulse(POWER_PULSE_MS);
      setState(ControllerState::PRESSING_POWER_BTN, reading);
      mqttBridgePublishEvent("CMD_POWER_ON", buildSnapshot(reading), "Dashboard power on");
      break;
    }

    case RemoteCommandType::GRACEFUL_OFF: {
      if (reading.state != PowerState::ON) {
        Serial.println("[CMD-MQTT] GRACEFUL_OFF ignored; PC is already OFF.");
        mqttBridgePublishEvent("CMD_IGNORED", buildSnapshot(reading), "PC already OFF");
        return;
      }
      if (relayIsActive()) {
        return;
      }
      shutdownPendingUntilMs = millis() + MANUAL_SHUTDOWN_WINDOW_MS;
      Serial.println("[CMD-MQTT] GRACEFUL_OFF executing (500ms pulse).");
      relayStartPulse(POWER_PULSE_MS);
      setState(ControllerState::PRESSING_SHUTDOWN_BTN, reading);
      mqttBridgePublishEvent("CMD_GRACEFUL_OFF", buildSnapshot(reading), "500ms ACPI shutdown");
      break;
    }

    case RemoteCommandType::FORCE_OFF: {
      if (reading.state != PowerState::ON) {
        Serial.println("[CMD-MQTT] FORCE_OFF ignored; PC is already OFF.");
        mqttBridgePublishEvent("CMD_IGNORED", buildSnapshot(reading), "PC already OFF");
        return;
      }
      if (relayIsActive()) {
        return;
      }
      shutdownPendingUntilMs = millis() + MANUAL_SHUTDOWN_WINDOW_MS;
      Serial.println("[CMD-MQTT] FORCE_OFF executing (5500ms hold).");
      relayStartPulse(FORCE_OFF_HOLD_MS);
      setState(ControllerState::PRESSING_SHUTDOWN_BTN, reading);
      mqttBridgePublishEvent("CMD_FORCE_OFF", buildSnapshot(reading), "5500ms hard power off");
      break;
    }

    case RemoteCommandType::SET_AUTO_RECOVERY: {
      stateStoreSetAutoRecovery(cmd.boolValue);
      Serial.printf("[CMD-MQTT] autoRecovery -> %s\n", cmd.boolValue ? "true" : "false");
      const StatusSnapshot snap = buildSnapshot(reading);
      mqttBridgePublishStatus(snap);
      mqttBridgePublishEvent(
          "AUTO_RECOVERY_CHANGED",
          snap,
          cmd.boolValue ? "Auto-recovery enabled" : "Auto-recovery disabled");
      break;
    }

    case RemoteCommandType::CLEAR_LOCKOUT: {
      bootAttempts = 0;
      if (state == ControllerState::LOCKOUT) {
        setState(ControllerState::OFF_DEBOUNCE, reading);
      }
      const StatusSnapshot snap = buildSnapshot(reading);
      mqttBridgePublishStatus(snap);
      mqttBridgePublishEvent("LOCKOUT_CLEARED", snap, "Cleared via dashboard");
      break;
    }

    case RemoteCommandType::REQUEST_STATUS: {
      mqttBridgePublishStatus(buildSnapshot(reading));
      break;
    }

    case RemoteCommandType::NONE:
    default:
      break;
  }
}

void handleSerialCommand(const PowerReading& reading) {
  if (!Serial.available()) {
    return;
  }
  String cmd = Serial.readStringUntil('\n');
  cmd.trim();
  cmd.toLowerCase();

  if (cmd == "status") {
    printTelemetry(reading);
  } else if (cmd == "pulse") {
    if (relayIsActive()) {
      Serial.println("[CMD] Relay already active.");
    } else {
      Serial.printf("[CMD] Manual %lu ms power pulse triggered.\n",
                    static_cast<unsigned long>(POWER_PULSE_MS));
      relayStartPulse(POWER_PULSE_MS);
    }
  } else if (cmd == "pause") {
    relayForceOff();
    setState(ControllerState::PAUSED, reading);
    Serial.println("[CMD] Auto power-on PAUSED. Send 'resume' to re-enable.");
  } else if (cmd == "resume") {
    bootAttempts = 0;
    stateStoreSetManualOffHold(false);
    setState(ControllerState::STABILIZE_WAIT, reading);
    Serial.println("[CMD] Auto power-on RESUMED.");
  } else if (cmd == "auto on") {
    stateStoreSetAutoRecovery(true);
    Serial.println("[CMD] autoRecovery = ON");
  } else if (cmd == "auto off") {
    stateStoreSetAutoRecovery(false);
    Serial.println("[CMD] autoRecovery = OFF");
  } else if (cmd == "help" || cmd.length() > 0) {
    Serial.println("[CMD] Commands: status | pulse | pause | resume | auto on | auto off | help");
  }
}

}  // namespace

void setup() {
  // Initialize relay FIRST so GPIO5 stays firmly LOW before anything else runs.
  relayInit();

  pinMode(PIN_STATUS_LED, OUTPUT);
  setStatusLed(false);

  Serial.begin(115200);
  delay(200);
  Serial.println();
  Serial.println("==========================================");
  Serial.println(" Echo Server Switch Firmware");
  Serial.println(" Core: Independent PWR_LED Auto-Recovery");
  Serial.println(" Web : Non-blocking MQTTS Telemetry/Ctrl");
  Serial.println("==========================================");

  stateStoreInit();
  powerSenseInit();
  mqttBridgeInit(handleRemoteCommand);

  state = ControllerState::STABILIZE_WAIT;
  stateEnteredMs = millis();
}

void loop() {
  // 1. Always service hardware safety, relay timer, and ADC sampling first.
  relayUpdate();
  powerSenseUpdate();
  updateStatusLed();

  const PowerReading reading = powerSenseCurrent();
  const PersistedConfig cfg = stateStoreGet();
  const uint32_t now = millis();

  handleSerialCommand(reading);

  if (shutdownPendingUntilMs != 0 && !isShutdownPending()) {
    shutdownPendingUntilMs = 0;
    Serial.println("[INFO] Manual shutdown window expired without PC turning off.");
  }

  if ((now - lastTelemetryMs) >= TELEMETRY_INTERVAL_MS) {
    lastTelemetryMs = now;
    printTelemetry(reading);
  }

  // 2. Run independent power-monitoring FSM (never waits for Wi-Fi or MQTT).
  switch (state) {
    case ControllerState::STABILIZE_WAIT: {
      if ((now - stateEnteredMs) >= BOOT_STABILIZE_MS) {
        if (reading.state == PowerState::ON) {
          bootAttempts = 0;
          stateStoreSetManualOffHold(false);
          setState(ControllerState::PC_RUNNING, reading);
        } else if (cfg.manualOffHold || !cfg.autoRecovery) {
          setState(ControllerState::PC_OFF_STANDBY, reading);
        } else {
          setState(ControllerState::OFF_DEBOUNCE, reading);
        }
      }
      break;
    }

    case ControllerState::PC_RUNNING: {
      if (reading.state == PowerState::OFF) {
        setState(ControllerState::OFF_DEBOUNCE, reading);
      } else if (bootAttempts > 0 &&
                 (now - stateEnteredMs) >= STABLE_RUN_RESET_MS) {
        bootAttempts = 0;
        Serial.println("[INFO] PC stable; boot attempt counter reset.");
        mqttBridgePublishStatus(buildSnapshot(reading));
      }
      break;
    }

    case ControllerState::OFF_DEBOUNCE: {
      if (reading.state == PowerState::ON) {
        setState(ControllerState::PC_RUNNING, reading);
      } else if ((now - stateEnteredMs) >= OFF_CONFIRM_MS) {
        if (isShutdownPending()) {
          shutdownPendingUntilMs = 0;
          stateStoreSetManualOffHold(true);
          Serial.println("[INFO] Manual shutdown confirmed; staying OFF in standby.");
          setState(ControllerState::PC_OFF_STANDBY, reading);
          mqttBridgePublishEvent("PC_MANUAL_OFF", buildSnapshot(reading), "Shutdown confirmed");
        } else if (cfg.manualOffHold || !cfg.autoRecovery) {
          setState(ControllerState::PC_OFF_STANDBY, reading);
        } else if (bootAttempts >= MAX_BOOT_ATTEMPTS) {
          setState(ControllerState::LOCKOUT, reading);
          mqttBridgePublishEvent("LOCKOUT_ENTERED", buildSnapshot(reading), "Max boot retries reached");
        } else {
          bootAttempts++;
          Serial.printf("[ACTION] PC power loss detected. Pulsing PWR_SW (%lu ms), attempt %u/%u\n",
                        static_cast<unsigned long>(POWER_PULSE_MS),
                        bootAttempts,
                        MAX_BOOT_ATTEMPTS);
          mqttBridgePublishEvent("AUTO_BOOT_TRIGGERED", buildSnapshot(reading), "Unexpected PC power off");
          relayStartPulse(POWER_PULSE_MS);
          setState(ControllerState::PRESSING_POWER_BTN, reading);
        }
      }
      break;
    }

    case ControllerState::PRESSING_POWER_BTN: {
      if (!relayIsActive()) {
        setState(ControllerState::WAIT_FOR_BOOT, reading);
      }
      break;
    }

    case ControllerState::PRESSING_SHUTDOWN_BTN: {
      if (!relayIsActive()) {
        setState(ControllerState::PC_RUNNING, reading);
      }
      break;
    }

    case ControllerState::WAIT_FOR_BOOT: {
      if (checkConfirmedOn(reading)) {
        Serial.println("[INFO] PC power-on confirmed via PWR_LED.");
        stateStoreSetManualOffHold(false);
        setState(ControllerState::PC_RUNNING, reading);
        mqttBridgePublishEvent("PC_BOOT_CONFIRMED", buildSnapshot(reading), "PWR_LED active");
      } else if ((now - stateEnteredMs) >= WAIT_FOR_BOOT_MS) {
        if (bootAttempts >= MAX_BOOT_ATTEMPTS) {
          Serial.println("[WARN] Max boot attempts reached. Entering LOCKOUT.");
          setState(ControllerState::LOCKOUT, reading);
          mqttBridgePublishEvent("LOCKOUT_ENTERED", buildSnapshot(reading), "Boot confirmation timed out");
        } else {
          Serial.println("[WARN] PC did not turn on. Entering cooldown.");
          setState(ControllerState::RETRY_COOLDOWN, reading);
          mqttBridgePublishEvent("BOOT_ATTEMPT_FAILED", buildSnapshot(reading), "Waiting cooldown");
        }
      }
      break;
    }

    case ControllerState::RETRY_COOLDOWN: {
      if (checkConfirmedOn(reading)) {
        stateStoreSetManualOffHold(false);
        setState(ControllerState::PC_RUNNING, reading);
        mqttBridgePublishEvent("PC_BOOT_CONFIRMED", buildSnapshot(reading), "Booted during cooldown");
      } else if ((now - stateEnteredMs) >= RETRY_COOLDOWN_MS) {
        setState(ControllerState::OFF_DEBOUNCE, reading);
      }
      break;
    }

    case ControllerState::PC_OFF_STANDBY: {
      if (checkConfirmedOn(reading)) {
        Serial.println("[INFO] Physical PC power-on detected; resuming monitoring.");
        stateStoreSetManualOffHold(false);
        bootAttempts = 0;
        setState(ControllerState::PC_RUNNING, reading);
        mqttBridgePublishEvent("PC_MANUAL_ON_DETECTED", buildSnapshot(reading), "Booted externally");
      }
      break;
    }

    case ControllerState::LOCKOUT: {
      if (checkConfirmedOn(reading)) {
        bootAttempts = 0;
        stateStoreSetManualOffHold(false);
        Serial.println("[INFO] Manual PC boot detected; clearing LOCKOUT.");
        setState(ControllerState::PC_RUNNING, reading);
        mqttBridgePublishEvent("LOCKOUT_CLEARED", buildSnapshot(reading), "Manual boot detected");
      } else if ((now - stateEnteredMs) >= LOCKOUT_AUTO_RETRY_MS) {
        bootAttempts = 0;
        Serial.println("[INFO] LOCKOUT timer expired; retrying power-on.");
        setState(ControllerState::OFF_DEBOUNCE, reading);
        mqttBridgePublishEvent("LOCKOUT_AUTO_RETRY", buildSnapshot(reading), "Retrying after lockout");
      }
      break;
    }

    case ControllerState::PAUSED: {
      break;
    }
  }

  // 3. Service Wi-Fi / MQTT / OTA completely non-blocking for the core FSM.
  // Avoid starting a TLS handshake while the relay is actively pulsing.
  const bool allowReconnect =
      !relayIsActive() &&
      state != ControllerState::PRESSING_POWER_BTN &&
      state != ControllerState::PRESSING_SHUTDOWN_BTN;

  mqttBridgeUpdate(allowReconnect, buildSnapshot(reading));

  if (!bootEventSent && mqttBridgeIsConnected()) {
    bootEventSent = true;
    mqttBridgePublishEvent("ESP_ONLINE", buildSnapshot(reading), "Connected to MQTT");
  }
}
