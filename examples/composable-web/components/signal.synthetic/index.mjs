export function sample(phase){return Object.freeze(Array.from({length:64},(_,i)=>.08+.92*Math.abs(Math.sin(i*.29+phase*6.283)*Math.cos(i*.71))));}
