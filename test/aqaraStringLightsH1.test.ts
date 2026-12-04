import {describe, expect, it} from "vitest";
import {findByDevice} from "../src/index";
import type {Definition, KeyValueAny, Zh} from "../src/lib/types";
import {mockDevice} from "./utils";

const hex = (value: string) => Buffer.from(value, "hex");

function lights(modelID = "lumi.models.4447_6205") {
    return mockDevice({modelID, endpoints: [{ID: 1, inputClusterIDs: [0x0000, 0x0003, 0x0006, 0x0008, 0x0300, 0xfc0f]}]});
}

async function set(device: Zh.Device, key: string, value: unknown, state: KeyValueAny = {}) {
    const definition: Definition = await findByDevice(device);
    const converter = definition.toZigbee.find((c) => c.key.includes(key));
    // @ts-expect-error mock meta
    const result = await converter.convertSet(device.getEndpoint(1), key, value, {
        device,
        message: {[key]: value},
        options: {},
        state,
    });
    return {result: result as {state: KeyValueAny}};
}

describe("Aqara Outdoor String Lights H1 (LB-L13D)", () => {
    describe("scene encoding", () => {
        // Expected bytes come from the external converter these lights were reverse engineered with.
        const sent = async (key: string, value: unknown) => {
            const device = lights();
            await set(device, key, JSON.stringify(value));
            return device.getEndpoint(1).command.mock.calls[0][2].scene;
        };

        it.each([
            ["stretch", ["#ff0000", "#00ff00"], "0100a5000301020ef40f021082a1041aa3d6547ba1041a4ccd9999"],
            [
                "gradient",
                [
                    {hue: 240, saturation: 100},
                    {r: 255, g: 255, b: 255},
                ],
                "0100a5000301020ef50f021082a1041a26660f5ca1041a500f543b",
            ],
            ["repeat", ["#ffa500", {x: 0.3, y: 0.3}], "0100a4000301010f021082a20901041a801f70d7a20901041a4ccd4ccd"],
            ["stretch", ["#ff8000"], "0100a5000301020ef40f011081a1041a8b016833"],
        ])("encodes a %s scene", async (mode, colors, expected) => {
            expect(await sent("custom_scene", {mode, colors})).toStrictEqual(hex(expected));
        });

        it("encodes an effect by name and by id", async () => {
            const expected = hex("0100a50001071108183213021482a1041aa3d6547ba1041a26660f5c");
            expect(await sent("custom_effect", {effect: "comet", speed: 50, colors: ["#ff0000", "#0000ff"]})).toStrictEqual(expected);
            expect(await sent("custom_effect", {effect: 17, speed: 50, colors: ["#ff0000", {r: 0, g: 0, b: 255}]})).toStrictEqual(expected);
        });

        it.each([
            ["an unknown mode", "custom_scene", {mode: "spiral", colors: ["#ff0000"]}, "mode must be"],
            ["no colors", "custom_scene", {mode: "stretch", colors: []}, "array of 1-23"],
            ["black", "custom_scene", {mode: "stretch", colors: ["#000000"]}, "Black"],
            ["a malformed color", "custom_scene", {mode: "stretch", colors: ["red"]}, "Invalid color"],
            ["an unknown effect", "custom_effect", {effect: "disco", speed: 50, colors: ["#ff0000"]}, "effect must be"],
            ["a speed out of range", "custom_effect", {effect: "comet", speed: 0, colors: ["#ff0000"]}, "speed must be"],
            ["a scene too large for one frame", "custom_scene", {mode: "repeat", colors: Array(8).fill("#ff0000")}, "too large"],
        ])("refuses %s", async (_, key, value, message) => {
            await expect(set(lights(), key, JSON.stringify(value))).rejects.toThrow(message);
        });
    });

    describe("definition", () => {
        it("exposes the names the existing external converter used", async () => {
            const definition = await findByDevice(lights());
            expect(definition.model).toBe("LB-L13D");
            const exposes = typeof definition.exposes === "function" ? definition.exposes(lights(), {}) : definition.exposes;
            expect(exposes.map((expose) => expose.property ?? expose.type)).toEqual(
                expect.arrayContaining([
                    "light",
                    "scene",
                    "scene_id",
                    "custom_scene",
                    "custom_effect",
                    "pattern",
                    "music_sync",
                    "music_sync_effect",
                    "music_sync_sensitivity",
                ]),
            );
        });

        it("gives the Permanent Outdoor Lights H1 the same controls", async () => {
            const permanent = await findByDevice(lights("lumi.models.4447_6206"));
            const strings = await findByDevice(lights());
            expect(permanent.model).toBe("LB-L15D");
            expect(permanent.whiteLabel?.map((w) => w.model)).toStrictEqual(["LB-L16D", "LB-L17D"]);
            const properties = async (definition: Definition, modelID?: string) =>
                (typeof definition.exposes === "function" ? definition.exposes(lights(modelID), {}) : definition.exposes).map(
                    (expose) => expose.property ?? expose.type,
                );
            expect(await properties(permanent, "lumi.models.4447_6206")).toStrictEqual(await properties(strings));
            expect(permanent.toZigbee.map((c) => c.key.join())).toStrictEqual(strings.toZigbee.map((c) => c.key.join()));
        });

        it("recalls a stored scene by label, switching music sync off first", async () => {
            const device = lights();
            const endpoint = device.getEndpoint(1);
            const label = "17 dynamic - rainbow (rainbow_fade)";
            const {result} = await set(device, "scene", label, {music_sync: "ON"});
            expect(endpoint.write).toHaveBeenCalledWith("manuSpecificLumiLight", {musicSync: 0}, {manufacturerCode: 0x115f});
            expect(endpoint.command).toHaveBeenCalledWith(
                "manuSpecificLumiLight",
                "recallScene",
                {sceneId: 17},
                {manufacturerCode: 0x115f, disableDefaultResponse: true},
            );
            expect(result).toStrictEqual({state: {scene_id: 17, scene: "17 dynamic - rainbow (rainbow_fade)", music_sync: "OFF", state: "ON"}});
        });

        it("sends a custom effect and puts the brightness back", async () => {
            const device = lights();
            const endpoint = device.getEndpoint(1);
            const value = {effect: "comet", speed: 50, colors: ["#ff0000", "#0000ff"]};
            const {result} = await set(device, "custom_effect", JSON.stringify(value), {brightness: 100});
            expect(endpoint.write).not.toHaveBeenCalled();
            expect(endpoint.command).toHaveBeenNthCalledWith(
                1,
                "manuSpecificLumiLight",
                "setScene",
                {scene: hex("0100a50001071108183213021482a1041aa3d6547ba1041a26660f5c")},
                {manufacturerCode: 0x115f, disableDefaultResponse: true},
            );
            expect(endpoint.command).toHaveBeenNthCalledWith(
                2,
                "genLevelCtrl",
                "moveToLevel",
                {level: 100, transtime: 0, optionsMask: 0, optionsOverride: 0},
                {disableDefaultResponse: true},
            );
            expect(result.state).toStrictEqual({custom_effect: JSON.stringify(value), music_sync: "OFF", state: "ON"});
        });

        it("builds a pattern from the first `colors` color pickers", async () => {
            const device = lights();
            const endpoint = device.getEndpoint(1);
            const pattern = {
                mode: "gradient",
                effect: "none",
                colors: 2,
                color_1: {hue: 240, saturation: 100},
                color_2: "#ffffff",
                color_3: "#ff0000",
            };
            const {result} = await set(device, "pattern", pattern);
            expect(endpoint.command).toHaveBeenCalledWith(
                "manuSpecificLumiLight",
                "setScene",
                {scene: hex("0100a5000301020ef50f021082a1041a26660f5ca1041a500f543b")},
                {manufacturerCode: 0x115f, disableDefaultResponse: true},
            );
            expect(result.state.pattern).toMatchObject(pattern);
            const definition = await findByDevice(device);
            const exposes = typeof definition.exposes === "function" ? definition.exposes(device, {}) : definition.exposes;
            const composite = exposes.find((expose) => expose.property === "pattern") as {features: {property: string}[]};
            expect(composite.features.map((f) => f.property)).toStrictEqual([
                "mode",
                "effect",
                "speed",
                "colors",
                ...Array.from({length: 8}, (_, i) => `color_${i + 1}`),
            ]);
        });
    });
});
