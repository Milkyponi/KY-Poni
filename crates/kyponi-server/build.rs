fn main() {
    println!("cargo:rerun-if-changed=../../dist/studio");
    println!("cargo:rerun-if-changed=../../src/catalog");
}
