export const TouchType = {
    Generic: 0,
    Token: 1,
    Pattern: 2,
    Navigation: 3,
    Ghost: 4 // duplicate/spurious touch or a leftover leg of a lifted mini: ignored
}

export class Touch {
    /**
     * @param {number} id      touch identifier
     * @param {Touch}  touch   DOM touch
     * @param {number} type    TouchType
     * @param {{x,y}}  client  client (viewport) coordinates in CSS px
     */
    constructor(id, touch, type, client) {
        this.id = id;
        this.touch = touch;
        this.client = client ?? { x: touch.clientX, y: touch.clientY };
        this.startCoord = { ...this.client };
        this.startTime = performance.now();
        this.touchType = type;
    }

    setTouch(touch, client) {
        this.touch = touch;
        this.client = client ?? { x: touch.clientX, y: touch.clientY };
    }

    getCoordinates() {
        return { ...this.client };
    }
}
