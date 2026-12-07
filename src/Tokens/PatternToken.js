import { moduleName } from "../../tui-vtt.js";
import { BaseToken } from "./BaseToken.js";

/** A token moved by a recognised mini (3-leg pattern) */
export class PatternToken extends BaseToken {
    constructor(id, token) {
        super(id, token);
        this.originPosition = { x: token.x, y: token.y };
    }

    setRotation(degrees) {
        if (!game.settings.get(moduleName, "patternRotation")) return;
        this.rotationAngle = degrees;
        if (this.token && !this.token.document.lockRotation) this.token.document.rotation = degrees;
    }

    async update(client, scaledCoords) {
        if (!this.token || !client || scaledCoords?.x === undefined) return false;
        this.rawCoordinates = client;
        if (this.token.can(game.user, "control")) this.token.control({ releaseOthers: false });
        await this.moveToken({ x: scaledCoords.x, y: scaledCoords.y });
        if (game.settings.get(moduleName, "movementMarker") && this.marker) this.marker.show();
        return true;
    }
}
