package com.im.server.service.impl;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.im.common.dto.DeptVO;
import com.im.common.entity.SysDept;
import com.im.common.entity.SysUser;
import com.im.common.exception.BusinessException;
import com.im.server.mapper.DeptMapper;
import com.im.server.mapper.UserMapper;
import com.im.server.service.DeptService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * 部门服务实现：处理组织架构树的构建与部门 CRUD。
 */
@Service
public class DeptServiceImpl implements DeptService {

    @Autowired
    private DeptMapper deptMapper;

    @Autowired(required = false)
    private UserMapper userMapper;

    @Override
    public List<DeptVO> getTree() {
        LambdaQueryWrapper<SysDept> wrapper = new LambdaQueryWrapper<>();
        wrapper.eq(SysDept::getStatus, 1)
               .orderByAsc(SysDept::getSortOrder);
        List<SysDept> deptList = deptMapper.selectList(wrapper);
        return buildTree(deptList, 0L, new HashSet<>());
    }

    @Override
    public List<DeptVO> getAllTree() {
        LambdaQueryWrapper<SysDept> wrapper = new LambdaQueryWrapper<>();
        wrapper.orderByAsc(SysDept::getSortOrder);
        List<SysDept> deptList = deptMapper.selectList(wrapper);
        return buildTree(deptList, 0L, new HashSet<>());
    }

    @Override
    public SysDept getById(Long id) {
        SysDept dept = deptMapper.selectById(id);
        if (dept == null) {
            throw new BusinessException(404, "部门不存在");
        }
        return dept;
    }

    @Override
    public SysDept create(SysDept dept) {
        if (dept.getParentId() == null) {
            dept.setParentId(0L);
        }
        dept.setCreateTime(LocalDateTime.now());
        dept.setUpdateTime(LocalDateTime.now());
        deptMapper.insert(dept);
        return dept;
    }

    @Override
    public SysDept update(SysDept dept) {
        if (dept == null || dept.getId() == null) {
            throw new BusinessException(400, "部门 ID 不能为空");
        }
        getById(dept.getId());
        Long targetParentId = dept.getParentId() == null ? 0L : dept.getParentId();
        if (Objects.equals(dept.getId(), targetParentId)) {
            throw new BusinessException(400, "上级部门不能为自身");
        }
        if (targetParentId > 0L) {
            assertNoParentCycle(dept.getId(), targetParentId);
        }
        dept.setParentId(targetParentId);
        dept.setUpdateTime(LocalDateTime.now());
        deptMapper.updateById(dept);
        return dept;
    }

    @Override
    public void delete(Long id) {
        getById(id);
        Long childCount = deptMapper.selectCount(new LambdaQueryWrapper<SysDept>()
                .eq(SysDept::getParentId, id));
        if (childCount != null && childCount > 0) {
            throw new BusinessException(409, "请先删除或移出下级部门");
        }
        if (userMapper != null) {
            Long memberCount = userMapper.selectCount(new LambdaQueryWrapper<SysUser>()
                    .eq(SysUser::getDeptId, id));
            if (memberCount != null && memberCount > 0) {
                throw new BusinessException(409, "该部门下仍有成员，无法删除");
            }
        }
        deptMapper.deleteById(id);
    }

    private void assertNoParentCycle(Long deptId, Long parentId) {
        Set<Long> visited = new HashSet<>();
        visited.add(deptId);
        Long cursor = parentId;
        while (cursor != null && cursor > 0L) {
            if (!visited.add(cursor)) {
                throw new BusinessException(400, "上级部门不能为当前部门的下级部门");
            }
            SysDept parent = deptMapper.selectById(cursor);
            if (parent == null) {
                throw new BusinessException(404, "上级部门不存在");
            }
            cursor = parent.getParentId();
        }
    }

    private List<DeptVO> buildTree(List<SysDept> allDepts, Long parentId, Set<Long> visited) {
        List<DeptVO> children = new ArrayList<>();
        for (SysDept dept : allDepts) {
            Long deptParentId = dept.getParentId() == null ? 0L : dept.getParentId();
            if (deptParentId.equals(parentId) && dept.getId() != null && visited.add(dept.getId())) {
                DeptVO vo = convertToVO(dept);
                vo.setChildren(buildTree(allDepts, dept.getId(), visited));
                children.add(vo);
            }
        }
        return children;
    }

    private DeptVO convertToVO(SysDept dept) {
        DeptVO vo = new DeptVO();
        vo.setId(dept.getId());
        vo.setName(dept.getName());
        vo.setParentId(dept.getParentId());
        vo.setSortOrder(dept.getSortOrder());
        vo.setStatus(dept.getStatus());
        return vo;
    }
}
