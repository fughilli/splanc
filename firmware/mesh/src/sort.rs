//! Sorting for the mesh's short lists (tens of entries): core's sort_unstable brings a recursive
//! quicksort per element type, about as much flash as everything else here, and at opt-level z
//! that recursion is a real one on a task's stack (stack_bound_test).

/// Insertion sort, ascending by `key`; stable, in place, no recursion.
pub fn by_key<T, K: Ord>(v: &mut [T], mut key: impl FnMut(&T) -> K) {
    for i in 1..v.len() {
        let mut j = i;
        while j > 0 && key(&v[j]) < key(&v[j - 1]) {
            v.swap(j, j - 1);
            j -= 1;
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn as_the_standard_stable_sort() {
        let mut x = 12345u32;
        for n in 0..70usize {
            let mut a: std::vec::Vec<(u32, usize)> = (0..n)
                .map(|i| {
                    x = x.wrapping_mul(1664525).wrapping_add(1013904223);
                    ((x >> 16) % 12, i)
                })
                .collect();
            let mut b = a.clone();
            super::by_key(&mut a, |e| e.0);
            b.sort_by_key(|e| e.0);
            assert_eq!(a, b, "{n} entries");
        }
    }
}
